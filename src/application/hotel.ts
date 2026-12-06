import { NextFunction, Request, Response } from "express";
import Hotel, {
  PUBLIC_HOTEL_FILTER,
  buildDefaultRoomTypes,
  inferSmartTags,
  normalizeHotelDoc,
  normalizeRoomTypes,
} from "./../infrastructure/schemas/Hotel";
import {
  computeNightlyOccupancyMap,
  startOfDay,
  toDateKey,
} from "./availability";
import Booking from "../infrastructure/schemas/Booking";
import Contact from "../infrastructure/schemas/Contact";
import PartnerApplication from "../infrastructure/schemas/PartnerApplication";
import NotFoundError from "../domain/errors/not-found-error";
import ValidationError from "../domain/errors/validation-error";
import ForbiddenError from "../domain/errors/forbidden-error";
import { CreateHotelDTO, UpdateHotelDTO } from "../domain/dtos/hotel";
import { removeHotelVector, upsertHotelVector } from "./embedding";
import { checkIsAdminRequest } from "../api/middlewares/authorization-middleware";

export const getAllHotels = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const hotels = await Hotel.find(PUBLIC_HOTEL_FILTER).sort({ createdAt: -1 });
    res.status(200).json(hotels.map(normalizeHotelDoc));
  } catch (error) {
    next(error);
  }
};

export const getAdminAllHotels = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const hotels = await Hotel.find().sort({ createdAt: -1 });
    res.status(200).json(hotels.map(normalizeHotelDoc));
  } catch (error) {
    next(error);
  }
};

export const getPartnerHotels = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const userId = (req as any)?.auth?.userId;
    const hotels = await Hotel.find({ ownerId: userId }).sort({ createdAt: -1 });
    res.status(200).json(hotels.map(normalizeHotelDoc));
  } catch (error) {
    next(error);
  }
};

export const getHotelLocations = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const hotels = await Hotel.find(PUBLIC_HOTEL_FILTER, { location: 1 });
    const countries = new Set<string>();
    hotels.forEach((h) => {
      if (!h.location) return;
      const parts = h.location.split(",").map((p) => p.trim());
      const countryOrCity = parts[parts.length - 1] || h.location.trim();
      if (countryOrCity) countries.add(countryOrCity);
    });
    res.status(200).json({ locations: ["ALL", ...Array.from(countries)] });
  } catch (error) {
    next(error);
  }
};

export const getHotelById = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const hotelId = req.params.id;
    const hotel = await Hotel.findById(hotelId);
    if (!hotel) {
      throw new NotFoundError("Hotel not found");
    }

    const isPubliclyVisible =
      (!hotel.approvalStatus || hotel.approvalStatus === "approved") &&
      hotel.isListed !== false;

    if (!isPubliclyVisible) {
      const userId = (req as any)?.auth?.userId;
      const isOwner = Boolean(userId && hotel.ownerId && hotel.ownerId === userId);
      const isAdminReq = userId ? await checkIsAdminRequest(req) : false;
      if (!isOwner && !isAdminReq) {
        throw new NotFoundError("Hotel not found");
      }
    }

    res.status(200).json(normalizeHotelDoc(hotel));
  } catch (error) {
    next(error);
  }
};

// Privacy-safe public endpoint returning ONLY date & room-category availability (zero guest PII)
export const getHotelAvailability = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const hotelId = req.params.id;
    const hotelDoc = await Hotel.findById(hotelId);
    if (!hotelDoc) {
      throw new NotFoundError("Hotel not found");
    }
    const hotel = normalizeHotelDoc(hotelDoc);
    const roomTypes = hotel.roomTypes || buildDefaultRoomTypes(hotel.price);

    const today = startOfDay(new Date());
    const horizonEnd = new Date(today);
    horizonEnd.setDate(horizonEnd.getDate() + 180);

    const checkInParam = req.query.checkIn ? startOfDay(String(req.query.checkIn)) : null;
    const checkOutParam = req.query.checkOut ? startOfDay(String(req.query.checkOut)) : null;

    const queryStart =
      checkInParam && !isNaN(checkInParam.getTime()) && checkInParam < today
        ? checkInParam
        : today;
    const queryEnd =
      checkOutParam && !isNaN(checkOutParam.getTime()) && checkOutParam > horizonEnd
        ? checkOutParam
        : horizonEnd;

    const { bookedByDate, blockedByDate } = await computeNightlyOccupancyMap(
      hotelId,
      roomTypes,
      queryStart,
      queryEnd
    );

    const unavailableDatesByRoomType: Record<string, string[]> = {};
    const remainingByDateAndRoomKey: Record<string, Record<string, number>> = {};

    for (const rt of roomTypes) {
      const key = rt.roomKey || rt.type;
      unavailableDatesByRoomType[key] = [];
    }

    const allDates = new Set<string>([
      ...Object.keys(bookedByDate),
      ...Object.keys(blockedByDate),
    ]);
    const fullyBookedDates: string[] = [];

    for (const dateKey of allDates) {
      let allTypesFull = true;
      remainingByDateAndRoomKey[dateKey] = {};

      for (const rt of roomTypes) {
        const key = rt.roomKey || rt.type;
        const total = Math.max(0, Number(rt.totalRooms) || 0);
        const booked = bookedByDate[dateKey]?.[key] || 0;
        const blocked = blockedByDate[dateKey]?.[key] || 0;
        const remaining =
          rt.isActive === false ? 0 : Math.max(0, total - booked - blocked);

        remainingByDateAndRoomKey[dateKey][key] = remaining;

        if (remaining <= 0) {
          unavailableDatesByRoomType[key].push(dateKey);
        } else {
          allTypesFull = false;
        }
      }
      if (allTypesFull) {
        fullyBookedDates.push(dateKey);
      }
    }

    // Compute exact minimum available rooms per category for a requested checkIn..checkOut stay
    const availableForRangeByRoomKey: Record<string, number> = {};
    if (
      checkInParam &&
      checkOutParam &&
      !isNaN(checkInParam.getTime()) &&
      !isNaN(checkOutParam.getTime()) &&
      checkOutParam > checkInParam
    ) {
      for (const rt of roomTypes) {
        const key = rt.roomKey || rt.type;
        if (rt.isActive === false) {
          availableForRangeByRoomKey[key] = 0;
          continue;
        }
        const total = Math.max(0, Number(rt.totalRooms) || 0);
        let minRemaining = total;
        const cursor = new Date(checkInParam);
        while (cursor < checkOutParam) {
          const dk = toDateKey(cursor);
          const booked = bookedByDate[dk]?.[key] || 0;
          const blocked = blockedByDate[dk]?.[key] || 0;
          const remaining = Math.max(0, total - booked - blocked);
          if (remaining < minRemaining) minRemaining = remaining;
          cursor.setDate(cursor.getDate() + 1);
        }
        availableForRangeByRoomKey[key] = minRemaining;
      }
    } else {
      for (const rt of roomTypes) {
        const key = rt.roomKey || rt.type;
        availableForRangeByRoomKey[key] =
          rt.isActive === false ? 0 : Math.max(0, Number(rt.totalRooms) || 0);
      }
    }

    res.status(200).json({
      hotelId,
      roomTypes,
      unavailableDatesByRoomType,
      remainingByDateAndRoomKey,
      availableForRangeByRoomKey,
      fullyBookedDates,
    });
  } catch (error) {
    next(error);
  }
};

export const createHotel = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const parsed = CreateHotelDTO.safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", ")
      );
    }

    const data = parsed.data;
    const roomTypes = normalizeRoomTypes(
      data.roomTypes && data.roomTypes.length > 0
        ? data.roomTypes
        : buildDefaultRoomTypes(data.price || 100),
      data.price || 100
    );

    // Derive hotel starting price from the lowest room category price so price & roomTypes stay connected
    const derivedBasePrice =
      roomTypes.length > 0
        ? Math.min(...roomTypes.map((r) => Number(r.price) || 0).filter((p) => p > 0))
        : Number(data.price) || 100;

    const images =
      data.images && data.images.length > 0
        ? Array.from(new Set([data.image, ...data.images]))
        : [data.image];
    const tags = inferSmartTags({
      description: data.description,
      price: derivedBasePrice,
      amenities: data.amenities,
      tags: data.tags,
    });

    const created = await Hotel.create({
      name: data.name,
      location: data.location,
      image: data.image,
      images,
      price: derivedBasePrice,
      description: data.description,
      amenities:
        data.amenities && data.amenities.length > 0
          ? data.amenities
          : undefined,
      roomTypes,
      policies: data.policies,
      coordinates: data.coordinates ?? undefined,
      tags,
      whatsappNumber: (data.whatsappNumber || "").replace(/[^0-9+]/g, ""),
      contactEmail: data.contactEmail || "",
      contactPhone: data.contactPhone || "",
      isListed: data.isListed ?? true,
      commissionRate: data.commissionRate ?? null,
      approvalStatus: "approved",
    });

    // Non-blocking vector sync
    upsertHotelVector(created).catch((err) =>
      console.warn("Vector sync warning on createHotel:", err?.message ?? err)
    );

    res.status(201).json(normalizeHotelDoc(created));
  } catch (error) {
    next(error);
  }
};

export const deleteHotel = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const hotelId = req.params.id;
    const deleted = await Hotel.findByIdAndDelete(hotelId);
    if (!deleted) {
      throw new NotFoundError("Hotel not found");
    }

    removeHotelVector(hotelId).catch((err) =>
      console.warn("Vector cleanup warning on deleteHotel:", err?.message ?? err)
    );

    res.status(200).json({ message: "Hotel deleted successfully" });
  } catch (error) {
    next(error);
  }
};

export const updateHotel = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const hotelId = req.params.id;
    const parsed = UpdateHotelDTO.safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", ")
      );
    }

    const existing = await Hotel.findById(hotelId);
    if (!existing) {
      throw new NotFoundError("Hotel not found");
    }

    const updatePayload: any = { ...parsed.data };
    if (updatePayload.roomTypes && updatePayload.roomTypes.length > 0) {
      updatePayload.roomTypes = normalizeRoomTypes(
        updatePayload.roomTypes,
        existing.price || 100
      );
      const minRoomPrice = Math.min(
        ...updatePayload.roomTypes
          .map((r: any) => Number(r.price) || 0)
          .filter((p: number) => p > 0)
      );
      if (minRoomPrice > 0) {
        updatePayload.price = minRoomPrice;
      }
    }
    if (updatePayload.image && updatePayload.images) {
      updatePayload.images = Array.from(
        new Set([updatePayload.image, ...updatePayload.images])
      );
    }
    if (typeof updatePayload.whatsappNumber === "string") {
      updatePayload.whatsappNumber = updatePayload.whatsappNumber.replace(
        /[^0-9+]/g,
        ""
      );
    }

    const updated = await Hotel.findByIdAndUpdate(hotelId, updatePayload, {
      new: true,
    });

    if (updated) {
      upsertHotelVector(updated).catch((err) =>
        console.warn("Vector sync warning on updateHotel:", err?.message ?? err)
      );
    }

    res.status(200).json(normalizeHotelDoc(updated));
  } catch (error) {
    next(error);
  }
};

export const createPartnerHotel = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const userId = (req as any)?.auth?.userId;
    const parsed = CreateHotelDTO.safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", ")
      );
    }

    const data = parsed.data;
    if (!data.whatsappNumber || data.whatsappNumber.replace(/[^0-9]/g, "").length < 7) {
      throw new ValidationError(
        "A valid hotel WhatsApp number (with country code) is required"
      );
    }

    const roomTypes = normalizeRoomTypes(
      data.roomTypes && data.roomTypes.length > 0
        ? data.roomTypes
        : buildDefaultRoomTypes(data.price || 100),
      data.price || 100
    );

    const derivedBasePrice =
      roomTypes.length > 0
        ? Math.min(...roomTypes.map((r) => Number(r.price) || 0).filter((p) => p > 0))
        : Number(data.price) || 100;

    const images =
      data.images && data.images.length > 0
        ? Array.from(new Set([data.image, ...data.images]))
        : [data.image];

    const tags = inferSmartTags({
      description: data.description,
      price: derivedBasePrice,
      amenities: data.amenities,
      tags: data.tags,
    });

    const created = await Hotel.create({
      name: data.name,
      location: data.location,
      image: data.image,
      images,
      price: derivedBasePrice,
      description: data.description,
      amenities:
        data.amenities && data.amenities.length > 0 ? data.amenities : undefined,
      roomTypes,
      policies: data.policies,
      coordinates: data.coordinates ?? undefined,
      tags,
      ownerId: userId,
      whatsappNumber: data.whatsappNumber.replace(/[^0-9+]/g, ""),
      contactEmail: data.contactEmail || "",
      contactPhone: data.contactPhone || "",
      approvalStatus: "pending",
      isListed: true,
      commissionRate: null,
    });

    res.status(201).json(normalizeHotelDoc(created));
  } catch (error) {
    next(error);
  }
};

export const updatePartnerHotel = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const hotelId = req.params.id;
    const userId = (req as any)?.auth?.userId;
    const existing = await Hotel.findById(hotelId);
    if (!existing) {
      throw new NotFoundError("Hotel not found");
    }
    if (existing.ownerId !== userId) {
      throw new ForbiddenError("You can only manage your own hotel properties");
    }

    const parsed = UpdateHotelDTO.safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", ")
      );
    }

    const updatePayload: any = { ...parsed.data };
    // Partners cannot self-modify commissionRate or approvalStatus
    delete updatePayload.commissionRate;
    delete updatePayload.approvalStatus;
    delete updatePayload.ownerId;

    if (updatePayload.roomTypes && updatePayload.roomTypes.length > 0) {
      updatePayload.roomTypes = normalizeRoomTypes(
        updatePayload.roomTypes,
        existing.price || 100
      );
      const minRoomPrice = Math.min(
        ...updatePayload.roomTypes
          .map((r: any) => Number(r.price) || 0)
          .filter((p: number) => p > 0)
      );
      if (minRoomPrice > 0) {
        updatePayload.price = minRoomPrice;
      }
    }
    if (updatePayload.image && updatePayload.images) {
      updatePayload.images = Array.from(
        new Set([updatePayload.image, ...updatePayload.images])
      );
    }
    if (typeof updatePayload.whatsappNumber === "string") {
      updatePayload.whatsappNumber = updatePayload.whatsappNumber.replace(
        /[^0-9+]/g,
        ""
      );
    }
    // If a previously rejected hotel is edited by partner, resubmit for review
    if (existing.approvalStatus === "rejected") {
      updatePayload.approvalStatus = "pending";
      updatePayload.rejectionReason = "";
    }

    const updated = await Hotel.findByIdAndUpdate(hotelId, updatePayload, {
      new: true,
    });

    if (updated && updated.approvalStatus === "approved") {
      upsertHotelVector(updated).catch((err) =>
        console.warn("Vector sync warning on updatePartnerHotel:", err?.message ?? err)
      );
    }

    res.status(200).json(normalizeHotelDoc(updated));
  } catch (error) {
    next(error);
  }
};

export const deletePartnerHotel = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const hotelId = req.params.id;
    const userId = (req as any)?.auth?.userId;
    const existing = await Hotel.findById(hotelId);
    if (!existing) {
      throw new NotFoundError("Hotel not found");
    }
    if (existing.ownerId !== userId) {
      throw new ForbiddenError("You can only delete your own hotel properties");
    }

    await Hotel.findByIdAndDelete(hotelId);
    removeHotelVector(hotelId).catch((err) =>
      console.warn("Vector cleanup warning on deletePartnerHotel:", err?.message ?? err)
    );

    res.status(200).json({ message: "Hotel deleted successfully" });
  } catch (error) {
    next(error);
  }
};

export const togglePartnerHotelListing = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const hotelId = req.params.id;
    const userId = (req as any)?.auth?.userId;
    const existing = await Hotel.findById(hotelId);
    if (!existing) {
      throw new NotFoundError("Hotel not found");
    }
    if (existing.ownerId !== userId) {
      throw new ForbiddenError("You can only manage your own hotel properties");
    }

    existing.isListed =
      typeof req.body?.isListed === "boolean"
        ? req.body.isListed
        : !existing.isListed;
    await existing.save();

    res.status(200).json(normalizeHotelDoc(existing));
  } catch (error) {
    next(error);
  }
};

export const updateHotelApproval = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const hotelId = req.params.id;
    const { approvalStatus, rejectionReason = "" } = req.body;
    if (!["pending", "approved", "rejected", "suspended"].includes(approvalStatus)) {
      throw new ValidationError(
        "approvalStatus must be pending, approved, rejected, or suspended"
      );
    }

    const hotel = await Hotel.findById(hotelId);
    if (!hotel) {
      throw new NotFoundError("Hotel not found");
    }

    hotel.approvalStatus = approvalStatus;
    hotel.rejectionReason =
      approvalStatus === "rejected" || approvalStatus === "suspended"
        ? String(rejectionReason || "")
        : "";
    await hotel.save();

    if (approvalStatus === "approved") {
      upsertHotelVector(hotel).catch((err) =>
        console.warn("Vector sync warning on approveHotel:", err?.message ?? err)
      );
    } else {
      removeHotelVector(hotelId).catch((err) =>
        console.warn("Vector cleanup warning on unapproveHotel:", err?.message ?? err)
      );
    }

    res.status(200).json({
      message: `Hotel status updated to ${approvalStatus}`,
      hotel: normalizeHotelDoc(hotel),
    });
  } catch (error) {
    next(error);
  }
};

export const getPartnerDashboardStats = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const userId = (req as any)?.auth?.userId;
    const myHotels = await Hotel.find({ ownerId: userId });
    const hotelIds = myHotels.map((h) => h._id);

    const bookings =
      hotelIds.length > 0
        ? await Booking.find({ hotelId: { $in: hotelIds } })
        : [];

    const now = new Date();
    let grossRevenue = 0;
    let totalCommissionDue = 0;
    let totalCommissionPaid = 0;
    let pendingConfirmCount = 0;
    let activeBookingsCount = 0;
    let completedCount = 0;
    let canceledCount = 0;

    for (const b of bookings as any[]) {
      const amount = Number(b.finalAmount ?? b.payment) || 0;
      const commAmount = Number(b.commissionAmount) || 0;
      if (b.status === "Canceled" || b.status === "No_Show") {
        canceledCount += 1;
      } else {
        grossRevenue += amount;
        if (b.commissionStatus === "Paid") {
          totalCommissionPaid += commAmount;
        } else if (b.commissionStatus === "Due") {
          totalCommissionDue += commAmount;
        }
        if (
          b.status === "Completed" ||
          (b.departureDate && new Date(b.departureDate) < now)
        ) {
          completedCount += 1;
        } else {
          activeBookingsCount += 1;
        }
        if (
          b.status === "Pending_Confirmation" ||
          b.paymentStatus === "Pending_WhatsApp"
        ) {
          pendingConfirmCount += 1;
        }
      }
    }

    const totalRooms = myHotels.reduce(
      (sum, h) =>
        sum +
        (h.roomTypes || []).reduce(
          (rSum: number, rt: any) => rSum + (Number(rt.totalRooms) || 0),
          0
        ),
      0
    );

    res.status(200).json({
      hotelsCount: myHotels.length,
      approvedHotelsCount: myHotels.filter((h) => h.approvalStatus === "approved").length,
      pendingHotelsCount: myHotels.filter((h) => h.approvalStatus === "pending").length,
      totalRooms,
      totalBookings: bookings.length,
      grossRevenue: Math.round(grossRevenue * 100) / 100,
      netEarnings:
        Math.round((grossRevenue - totalCommissionDue - totalCommissionPaid) * 100) /
        100,
      commissionDue: Math.round(totalCommissionDue * 100) / 100,
      commissionPaid: Math.round(totalCommissionPaid * 100) / 100,
      pendingConfirmCount,
      activeBookingsCount,
      completedCount,
      canceledCount,
    });
  } catch (error) {
    next(error);
  }
};

export const getAdminDashboardStats = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const [
      hotelsCount,
      pendingHotelsCount,
      pendingPartnerAppsCount,
      bookings,
      unreadContactsCount,
    ] = await Promise.all([
      Hotel.countDocuments(),
      Hotel.countDocuments({ approvalStatus: "pending" }),
      PartnerApplication.countDocuments({ status: "pending" }),
      Booking.find().populate({ path: "hotelId", model: "Hotel" }),
      Contact.countDocuments({ status: { $ne: "resolved" } }),
    ]);

    const now = new Date();
    let totalRevenue = 0;
    let ongoingCount = 0;
    let completedCount = 0;
    let canceledCount = 0;
    let whatsappPendingCount = 0;

    for (const b of bookings) {
      const amount = Number((b as any).payment) || 0;
      if (b.status === "Canceled") {
        canceledCount += 1;
      } else {
        totalRevenue += amount;
        if (
          b.status === "Completed" ||
          (b.departureDate && new Date(b.departureDate) < now)
        ) {
          completedCount += 1;
        } else {
          ongoingCount += 1;
        }
        if ((b as any).paymentStatus === "Pending_WhatsApp") {
          whatsappPendingCount += 1;
        }
      }
    }

    res.status(200).json({
      hotelsCount,
      pendingHotelsCount,
      pendingPartnerAppsCount,
      totalBookings: bookings.length,
      totalRevenue,
      ongoingCount,
      completedCount,
      canceledCount,
      whatsappPendingCount,
      unreadContactsCount,
    });
  } catch (error) {
    next(error);
  }
};
