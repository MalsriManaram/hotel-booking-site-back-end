import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import Hotel, {
  normalizeHotelDoc,
  normalizeRoomTypes,
} from "../infrastructure/schemas/Hotel";
import Booking from "../infrastructure/schemas/Booking";
import RoomBlock from "../infrastructure/schemas/RoomBlock";
import NotFoundError from "../domain/errors/not-found-error";
import ForbiddenError from "../domain/errors/forbidden-error";
import ValidationError from "../domain/errors/validation-error";
import { checkIsAdminRequest } from "../api/middlewares/authorization-middleware";
import { upsertHotelVector } from "./embedding";
import { invalidateHotelFiltersCache } from "./hotel-filters";
import { expireOverdueUnpaidBookings } from "./booking-helpers";

export const INACTIVE_BOOKING_STATUSES = ["Canceled", "No_Show", "Expired"];

export function toDateKey(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function startOfDay(input: Date | string): Date {
  if (typeof input === "string") {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input.trim());
    if (match) {
      return new Date(
        Number(match[1]),
        Number(match[2]) - 1,
        Number(match[3]),
        0,
        0,
        0,
        0
      );
    }
  }
  const d = new Date(input);
  d.setHours(0, 0, 0, 0);
  return d;
}

export function findMatchingRoomType(roomTypes: any[], requestedKeyOrType: string) {
  const needle = String(requestedKeyOrType || "").trim().toLowerCase();
  if (!needle) return roomTypes[0] || null;

  return (
    roomTypes.find((r: any) => (r.roomKey || "").toLowerCase() === needle) ||
    roomTypes.find((r: any) => (r.type || "").toLowerCase() === needle) ||
    roomTypes.find((r: any) => (r.name || "").toLowerCase() === needle) ||
    null
  );
}

export async function computeNightlyOccupancyMap(
  hotelId: string,
  roomTypes: any[],
  windowStart: Date,
  windowEnd: Date
) {
  // Release any expired 12-hour unpaid holds or overdue slip resubmissions before checking inventory
  await expireOverdueUnpaidBookings({ hotelId });

  const [activeBookings, blocks] = await Promise.all([
    Booking.find(
      {
        hotelId,
        status: { $nin: INACTIVE_BOOKING_STATUSES },
        arrivalDate: { $lt: windowEnd },
        departureDate: { $gt: windowStart },
      },
      { arrivalDate: 1, departureDate: 1, roomType: 1, roomKey: 1, roomsCount: 1 }
    ),
    RoomBlock.find({
      hotelId,
      startDate: { $lte: windowEnd },
      endDate: { $gte: windowStart },
    }),
  ]);

  const bookedByDate: Record<string, Record<string, number>> = {};
  const blockedByDate: Record<string, Record<string, number>> = {};

  for (const b of activeBookings as any[]) {
    const matched = findMatchingRoomType(roomTypes, b.roomKey || b.roomType);
    const key = matched ? matched.roomKey : (b.roomKey || b.roomType || "single").toLowerCase();
    const qty = Math.max(1, Number(b.roomsCount) || 1);

    const s = startOfDay(b.arrivalDate);
    const e = startOfDay(b.departureDate);
    const cursor = new Date(Math.max(s.getTime(), windowStart.getTime()));
    const stop = new Date(Math.min(e.getTime(), windowEnd.getTime()));

    while (cursor < stop) {
      const dk = toDateKey(cursor);
      if (!bookedByDate[dk]) bookedByDate[dk] = {};
      bookedByDate[dk][key] = (bookedByDate[dk][key] || 0) + qty;
      cursor.setDate(cursor.getDate() + 1);
    }
  }

  for (const blk of blocks as any[]) {
    const matched = findMatchingRoomType(roomTypes, blk.roomKey);
    const key = matched ? matched.roomKey : String(blk.roomKey || "").toLowerCase();
    const qty = Math.max(1, Number(blk.blockedRooms) || 1);

    const s = startOfDay(blk.startDate);
    // RoomBlock endDate is inclusive
    const eInclusive = startOfDay(blk.endDate);
    const eExclusive = new Date(eInclusive);
    eExclusive.setDate(eExclusive.getDate() + 1);

    const cursor = new Date(Math.max(s.getTime(), windowStart.getTime()));
    const stop = new Date(Math.min(eExclusive.getTime(), windowEnd.getTime()));

    while (cursor < stop) {
      const dk = toDateKey(cursor);
      if (!blockedByDate[dk]) blockedByDate[dk] = {};
      blockedByDate[dk][key] = (blockedByDate[dk][key] || 0) + qty;
      cursor.setDate(cursor.getDate() + 1);
    }
  }

  return { bookedByDate, blockedByDate, blocks };
}

export async function assertRoomAvailability(params: {
  hotelId: string;
  roomTypes: any[];
  matchedRoom: any;
  arrival: Date;
  departure: Date;
  roomsCount: number;
}) {
  const { hotelId, roomTypes, matchedRoom, arrival, departure, roomsCount } = params;

  if (matchedRoom.isActive === false) {
    throw new ValidationError(
      `${matchedRoom.name} is currently paused and not accepting bookings.`
    );
  }

  const totalRooms = Math.max(0, Number(matchedRoom.totalRooms) || 0);
  if (totalRooms < roomsCount) {
    throw new ValidationError(
      `Only ${totalRooms} ${matchedRoom.name} room(s) exist at this property.`
    );
  }

  const start = startOfDay(arrival);
  const end = startOfDay(departure);

  const { bookedByDate, blockedByDate } = await computeNightlyOccupancyMap(
    hotelId,
    roomTypes,
    start,
    end
  );

  const key = matchedRoom.roomKey || matchedRoom.type;
  const cursor = new Date(start);
  while (cursor < end) {
    const dk = toDateKey(cursor);
    const booked = bookedByDate[dk]?.[key] || 0;
    const blocked = blockedByDate[dk]?.[key] || 0;
    const remaining = Math.max(0, totalRooms - booked - blocked);

    if (remaining < roomsCount) {
      throw new ValidationError(
        remaining === 0
          ? `No ${matchedRoom.name} availability left on ${dk}. Please try another room category or dates.`
          : `Only ${remaining} ${matchedRoom.name} room(s) left on ${dk} (you requested ${roomsCount}).`
      );
    }
    cursor.setDate(cursor.getDate() + 1);
  }
}

async function assertCanManageHotel(req: Request, hotelId: string) {
  const hotelDoc = await Hotel.findById(hotelId);
  if (!hotelDoc) {
    throw new NotFoundError("Hotel not found");
  }
  const userId = (req as any)?.auth?.userId;
  const isAdminReq = await checkIsAdminRequest(req);
  if (!isAdminReq && hotelDoc.ownerId !== userId) {
    throw new ForbiddenError("You can only manage inventory for your own hotels");
  }
  return hotelDoc;
}

export const getPartnerHotelInventory = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const hotelId = req.params.id;
    const hotelDoc = await assertCanManageHotel(req, hotelId);
    const hotel = normalizeHotelDoc(hotelDoc, { includePrivateContact: true });
    const roomTypes = hotel.roomTypes || [];

    const days = Math.min(90, Math.max(7, Number(req.query.days) || 21));
    const windowStart = startOfDay(
      req.query.startDate ? String(req.query.startDate) : new Date()
    );
    const windowEnd = new Date(windowStart);
    windowEnd.setDate(windowEnd.getDate() + days);

    const { bookedByDate, blockedByDate, blocks } =
      await computeNightlyOccupancyMap(hotelId, roomTypes, windowStart, windowEnd);

    const calendar: Array<{
      date: string;
      rooms: Record<
        string,
        { total: number; booked: number; blocked: number; available: number; isActive: boolean }
      >;
    }> = [];

    const cursor = new Date(windowStart);
    while (cursor < windowEnd) {
      const dk = toDateKey(cursor);
      const dayEntry: Record<string, any> = {};
      for (const rt of roomTypes) {
        const key = rt.roomKey || rt.type;
        const total = Math.max(0, Number(rt.totalRooms) || 0);
        const booked = bookedByDate[dk]?.[key] || 0;
        const blocked = Math.min(total, blockedByDate[dk]?.[key] || 0);
        const available =
          rt.isActive === false ? 0 : Math.max(0, total - booked - blocked);
        dayEntry[key] = {
          total,
          booked,
          blocked,
          available,
          isActive: rt.isActive !== false,
        };
      }
      calendar.push({ date: dk, rooms: dayEntry });
      cursor.setDate(cursor.getDate() + 1);
    }

    const upcomingBlocks = await RoomBlock.find({
      hotelId,
      endDate: { $gte: startOfDay(new Date()) },
    }).sort({ startDate: 1 });

    res.status(200).json({
      hotelId,
      hotelName: hotel.name,
      roomOrganizationMode: hotel.roomOrganizationMode || "categories",
      pendingRoomChanges: hotel.pendingRoomChanges || null,
      roomTypes,
      calendar,
      blocks: upcomingBlocks.length ? upcomingBlocks : blocks,
    });
  } catch (error) {
    next(error);
  }
};

const UpdateRoomInventoryDTO = z.object({
  roomTypes: z
    .array(
      z.object({
        roomKey: z.string().optional(),
        type: z.string().trim().max(60).optional().default("custom"),
        categoryLabel: z.string().trim().max(80).optional().default(""),
        name: z.string().min(1),
        description: z.string().optional().default(""),
        price: z.coerce.number().min(1),
        capacityAdults: z.coerce.number().min(1).default(2),
        capacityChildren: z.coerce.number().min(0).default(1),
        totalRooms: z.coerce.number().min(0),
        isActive: z.boolean().optional().default(true),
      })
    )
    .min(1, "At least one room is required"),
});

export const updatePartnerRoomInventory = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const hotelId = req.params.id;
    const hotelDoc: any = await assertCanManageHotel(req, hotelId);

    const parsed = UpdateRoomInventoryDTO.safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", ")
      );
    }

    const mode: "categories" | "rooms_only" =
      hotelDoc.roomOrganizationMode === "rooms_only"
        ? "rooms_only"
        : "categories";

    // Instant availability endpoint updates only room counts (totalRooms) & active/paused status
    // on existing approved rooms so room names, categories, and pricing still go through Admin approval.
    const isAdminReq = await checkIsAdminRequest(req);
    const existingRooms = Array.isArray(hotelDoc.roomTypes)
      ? hotelDoc.roomTypes
      : [];

    let nextRooms: any[];
    if (isAdminReq || existingRooms.length === 0) {
      nextRooms = normalizeRoomTypes(parsed.data.roomTypes, hotelDoc.price, mode);
    } else {
      const incomingByKey = new Map(
        parsed.data.roomTypes.map((r) => [
          String(r.roomKey || r.name || "").toLowerCase(),
          r,
        ])
      );
      nextRooms = existingRooms.map((existing: any) => {
        const match =
          incomingByKey.get(String(existing.roomKey || "").toLowerCase()) ||
          incomingByKey.get(String(existing.name || "").toLowerCase());
        if (!match) return existing;
        return {
          ...(typeof existing.toObject === "function"
            ? existing.toObject()
            : existing),
          totalRooms: Math.max(0, Number(match.totalRooms) || 0),
          isActive: match.isActive !== false,
        };
      });
    }

    const normalized = normalizeRoomTypes(nextRooms, hotelDoc.price, mode);
    const activePrices = normalized
      .filter((r) => r.isActive && r.price > 0)
      .map((r) => r.price);
    const allPrices = normalized.map((r) => r.price).filter((p) => p > 0);
    const minPrice =
      activePrices.length > 0
        ? Math.min(...activePrices)
        : allPrices.length > 0
        ? Math.min(...allPrices)
        : hotelDoc.price;

    hotelDoc.roomTypes = normalized as any;
    hotelDoc.price = minPrice;
    await hotelDoc.save();

    invalidateHotelFiltersCache();
    if (hotelDoc.approvalStatus === "approved") {
      upsertHotelVector(hotelDoc).catch(() => {});
    }

    res.status(200).json({
      message: "Room availability updated instantly",
      hotel: normalizeHotelDoc(hotelDoc, { includePrivateContact: true }),
    });
  } catch (error) {
    next(error);
  }
};

const CreateBlockDTO = z.object({
  roomKey: z.string().min(1, "Room category is required"),
  startDate: z.string().min(1, "Start date is required"),
  endDate: z.string().min(1, "End date is required"),
  blockedRooms: z.coerce.number().min(1, "Block at least 1 room"),
  reason: z.string().max(200).optional().default("Manual block / Walk-in"),
});

export const createRoomBlock = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const hotelId = req.params.id;
    const userId = (req as any)?.auth?.userId;
    const hotelDoc = await assertCanManageHotel(req, hotelId);
    const hotel = normalizeHotelDoc(hotelDoc);

    const parsed = CreateBlockDTO.safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", ")
      );
    }

    const matched = findMatchingRoomType(hotel.roomTypes || [], parsed.data.roomKey);
    if (!matched) {
      throw new ValidationError("Selected room category does not exist on this hotel");
    }

    const start = startOfDay(parsed.data.startDate);
    const end = startOfDay(parsed.data.endDate);
    if (isNaN(start.getTime()) || isNaN(end.getTime())) {
      throw new ValidationError("Invalid start or end date");
    }
    if (end < start) {
      throw new ValidationError("End date cannot be before start date");
    }

    const cappedRooms = Math.min(
      Math.max(1, Number(matched.totalRooms) || 1),
      parsed.data.blockedRooms
    );

    const block = await RoomBlock.create({
      hotelId,
      roomKey: matched.roomKey,
      startDate: start,
      endDate: end,
      blockedRooms: cappedRooms,
      reason: parsed.data.reason || "Manual block / Walk-in",
      createdBy: userId,
    });

    res.status(201).json({ message: "Room block added", block });
  } catch (error) {
    next(error);
  }
};

export const deleteRoomBlock = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { id: hotelId, blockId } = req.params;
    await assertCanManageHotel(req, hotelId);

    const deleted = await RoomBlock.findOneAndDelete({
      _id: blockId,
      hotelId,
    });
    if (!deleted) {
      throw new NotFoundError("Room block not found");
    }

    res.status(200).json({ message: "Room block removed" });
  } catch (error) {
    next(error);
  }
};
