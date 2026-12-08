import { NextFunction, Request, Response } from "express";
import Hotel, {
  PUBLIC_HOTEL_FILTER,
  buildDefaultRoomTypes,
  inferSmartTags,
  normalizeHotelDoc,
  normalizeRoomTypes,
} from "./../infrastructure/schemas/Hotel";
import { ensureExistingHotelsPartnerReady } from "../infrastructure/seed-hotels";
import logger from "../infrastructure/logger";
import Booking from "../infrastructure/schemas/Booking";
import Contact from "../infrastructure/schemas/Contact";
import PartnerApplication from "../infrastructure/schemas/PartnerApplication";
import PartnerProfile from "../infrastructure/schemas/PartnerProfile";
import NotFoundError from "../domain/errors/not-found-error";
import ValidationError from "../domain/errors/validation-error";
import { CreateHotelDTO, UpdateHotelDTO } from "../domain/dtos/hotel";
import { removeHotelVector, upsertHotelVector } from "./embedding";
import { invalidateHotelFiltersCache } from "./hotel-filters";
import {
  sendBookingEmail,
  syncBookingLifecycleStatuses,
} from "./booking-helpers";
import { checkIsAdminRequest } from "../api/middlewares/authorization-middleware";
import {
  computeNightlyOccupancyMap,
  startOfDay,
  toDateKey,
} from "./availability";

export const getAllHotels = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    await ensureExistingHotelsPartnerReady();
    const limitParam = Number(req.query.limit);
    const pageParam = Number(req.query.page);
    const query = Hotel.find(PUBLIC_HOTEL_FILTER).sort({ createdAt: -1 }).lean();
    if (Number.isFinite(limitParam) && limitParam > 0) {
      const safeLimit = Math.min(100, Math.floor(limitParam));
      const safePage = Number.isFinite(pageParam) && pageParam > 0 ? Math.floor(pageParam) : 1;
      query.skip((safePage - 1) * safeLimit).limit(safeLimit);
    }
    const hotels = await query;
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
    await ensureExistingHotelsPartnerReady();
    const hotels = await Hotel.find().sort({ createdAt: -1 });
    res
      .status(200)
      .json(hotels.map((h) => normalizeHotelDoc(h, { includePrivateContact: true })));
  } catch (error) {
    next(error);
  }
};

export const getHotelLocations = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    await ensureExistingHotelsPartnerReady();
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
    await ensureExistingHotelsPartnerReady();
    const hotelId = req.params.id;
    const hotel = await Hotel.findById(hotelId);
    if (!hotel) {
      throw new NotFoundError("Hotel not found");
    }

    const isPubliclyVisible =
      (!hotel.approvalStatus || hotel.approvalStatus === "approved") &&
      hotel.isListed !== false;

    const userId = (req as any)?.auth?.userId;
    const isOwner = Boolean(userId && hotel.ownerId && hotel.ownerId === userId);
    const isAdminReq = userId ? await checkIsAdminRequest(req) : false;

    if (!isPubliclyVisible && !isOwner && !isAdminReq) {
      throw new NotFoundError("Hotel not found");
    }

    res
      .status(200)
      .json(
        normalizeHotelDoc(hotel, {
          includePrivateContact: isOwner || isAdminReq,
        })
      );
  } catch (error) {
    next(error);
  }
};

export const getHotelAvailability = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    await ensureExistingHotelsPartnerReady();
    const hotelId = req.params.id;
    const hotelDoc = await Hotel.findById(hotelId);
    if (!hotelDoc) {
      throw new NotFoundError("Hotel not found");
    }
    const hotel = normalizeHotelDoc(hotelDoc);
    const roomTypes = Array.isArray(hotel.roomTypes) ? hotel.roomTypes : [];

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
      unavailableDatesByRoomType[rt.roomKey || rt.type] = [];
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
    const roomMode: "categories" | "rooms_only" =
      data.roomOrganizationMode === "rooms_only" ? "rooms_only" : "categories";
    const roomTypes = normalizeRoomTypes(
      data.roomTypes && data.roomTypes.length > 0
        ? data.roomTypes
        : buildDefaultRoomTypes(data.price || 100),
      data.price || 100,
      roomMode
    );

    const derivedBasePrice =
      roomTypes.length > 0
        ? Math.min(...roomTypes.map((r) => Number(r.price) || 0).filter((p) => p > 0))
        : Number(data.price) || 100;

    const images =
      data.images && data.images.length > 0
        ? Array.from(new Set([data.image, ...data.images]))
        : [data.image];
    const tags = Array.isArray(data.tags)
      ? data.tags.map((t) => t.trim()).filter(Boolean)
      : [];

    const created = await Hotel.create({
      name: data.name,
      location: data.location,
      image: data.image,
      images,
      price: derivedBasePrice,
      description: data.description,
      amenities: Array.isArray(data.amenities) ? data.amenities : [],
      roomOrganizationMode: roomMode,
      roomTypes,
      policies: data.policies,
      coordinates: data.coordinates ?? undefined,
      tags,
      whatsappNumber: (data.whatsappNumber || "").replace(/[^0-9+]/g, ""),
      contactEmail: data.contactEmail || "",
      contactPhone: data.contactPhone || "",
      payoutBankDetails: data.payoutBankDetails,
      isListed: data.isListed ?? true,
      commissionRate: data.commissionRate ?? null,
      approvalStatus: "approved",
    });

    invalidateHotelFiltersCache();
    upsertHotelVector(created).catch((err) =>
      logger.warn("Vector sync warning on createHotel:", err?.message ?? err)
    );

    res
      .status(201)
      .json(normalizeHotelDoc(created, { includePrivateContact: true }));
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
    await ensureExistingHotelsPartnerReady();
    const hotelId = req.params.id;
    const deleted = await Hotel.findByIdAndDelete(hotelId);
    if (!deleted) {
      throw new NotFoundError("Hotel not found");
    }

    invalidateHotelFiltersCache();
    removeHotelVector(hotelId).catch((err) =>
      logger.warn("Vector cleanup warning on deleteHotel:", err?.message ?? err)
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
    await ensureExistingHotelsPartnerReady();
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
    delete updatePayload.ownerId;
    const nextMode: "categories" | "rooms_only" =
      updatePayload.roomOrganizationMode === "rooms_only" ||
      (updatePayload.roomOrganizationMode === undefined &&
        (existing as any).roomOrganizationMode === "rooms_only")
        ? "rooms_only"
        : "categories";
    if (updatePayload.roomTypes && updatePayload.roomTypes.length > 0) {
      updatePayload.roomTypes = normalizeRoomTypes(
        updatePayload.roomTypes,
        existing.price || 100,
        nextMode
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
      invalidateHotelFiltersCache();
      upsertHotelVector(updated).catch((err) =>
        logger.warn("Vector sync warning on updateHotel:", err?.message ?? err)
      );
    }

    res
      .status(200)
      .json(normalizeHotelDoc(updated, { includePrivateContact: true }));
  } catch (error) {
    next(error);
  }
};

export const reviewHotelRoomChangesAdmin = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const hotelId = req.params.id;
    const adminId = (req as any)?.auth?.userId || null;
    const decision = String(req.body?.decision || "").trim().toLowerCase();
    const rejectionReason = String(req.body?.rejectionReason || "")
      .trim()
      .slice(0, 400);

    if (!["approve", "reject"].includes(decision)) {
      throw new ValidationError('decision must be "approve" or "reject"');
    }

    const hotel: any = await Hotel.findById(hotelId);
    if (!hotel) {
      throw new NotFoundError("Hotel not found");
    }

    const pending = hotel.pendingRoomChanges;
    if (
      !pending ||
      pending.status !== "pending" ||
      !Array.isArray(pending.roomTypes) ||
      pending.roomTypes.length === 0
    ) {
      throw new ValidationError(
        "There are no pending room or category changes to review for this property."
      );
    }

    let partnerEmail = hotel.contactEmail || "";
    if (!partnerEmail && hotel.ownerId) {
      const profile: any = await PartnerProfile.findOne({
        userId: hotel.ownerId,
      })
        .select("contactEmail")
        .lean();
      partnerEmail = profile?.contactEmail || "";
    }

    const proposedMode: "categories" | "rooms_only" =
      pending.roomOrganizationMode === "rooms_only"
        ? "rooms_only"
        : "categories";

    if (decision === "approve") {
      const normalized = normalizeRoomTypes(
        pending.roomTypes,
        hotel.price || 100,
        proposedMode
      );
      const activePrices = normalized
        .filter((r: any) => r.isActive && r.price > 0)
        .map((r: any) => r.price);
      const allPrices = normalized
        .map((r: any) => r.price)
        .filter((p: number) => p > 0);
      const minPrice =
        activePrices.length > 0
          ? Math.min(...activePrices)
          : allPrices.length > 0
          ? Math.min(...allPrices)
          : hotel.price;

      hotel.roomOrganizationMode = proposedMode;
      hotel.roomTypes = normalized;
      hotel.price = minPrice;
      hotel.pendingRoomChanges = {
        status: "none",
        roomOrganizationMode: proposedMode,
        roomTypes: [],
        note: "",
        rejectionReason: "",
        submittedAt: null,
        submittedBy: null,
        reviewedAt: new Date(),
        reviewedBy: adminId,
      };
      await hotel.save();

      invalidateHotelFiltersCache();
      if (hotel.approvalStatus === "approved") {
        upsertHotelVector(hotel).catch(() => {});
      }

      if (partnerEmail) {
        sendBookingEmail({
          to: partnerEmail,
          subject: `Approved: Room & Category Changes Live — ${hotel.name}`,
          heading: "Your Room & Category Changes Have Been Approved!",
          bookingRef: `ROOMS-${String(hotel._id).slice(-6).toUpperCase()}`,
          hotelName: hotel.name,
          roomName:
            proposedMode === "rooms_only"
              ? `Rooms Only (${normalized.length} named rooms)`
              : `Categorized Rooms (${normalized.length} categories)`,
          roomsCount: normalized.reduce(
            (sum: number, r: any) => sum + (Number(r.totalRooms) || 0),
            0
          ),
          arrivalDate: new Date(),
          departureDate: new Date(),
          totalPrice: minPrice,
          priceLabel: "Updated Starting Rate",
          statusLabel: "Approved & Published Live",
          extraNote:
            "StayLux Admin has approved your room/category edits. Your updated rooms and rates are now live for guest bookings.",
        }).catch(() => {});
      }

      res.status(200).json({
        message: `Approved and published new room setup for ${hotel.name}!`,
        hotel: normalizeHotelDoc(hotel, { includePrivateContact: true }),
      });
      return;
    }

    hotel.pendingRoomChanges.status = "rejected";
    hotel.pendingRoomChanges.rejectionReason =
      rejectionReason ||
      "Requested room/category changes need revision. Please review and resubmit.";
    hotel.pendingRoomChanges.reviewedAt = new Date();
    hotel.pendingRoomChanges.reviewedBy = adminId;
    await hotel.save();

    if (partnerEmail) {
      sendBookingEmail({
        to: partnerEmail,
        subject: `Revision Requested: Room & Category Changes — ${hotel.name}`,
        heading: "Room & Category Update Requires Revision",
        bookingRef: `ROOMS-${String(hotel._id).slice(-6).toUpperCase()}`,
        hotelName: hotel.name,
        roomName:
          proposedMode === "rooms_only" ? "Rooms Only Setup" : "Room Categories",
        roomsCount: pending.roomTypes.length,
        arrivalDate: new Date(),
        departureDate: new Date(),
        totalPrice: hotel.price || 0,
        priceLabel: "Current Starting Rate",
        statusLabel: "Changes Requested by Admin",
        extraNote: `Admin Note: ${hotel.pendingRoomChanges.rejectionReason} — Your existing live rooms remain active. Open My Properties or Room Availability to revise and resubmit.`,
      }).catch(() => {});
    }

    res.status(200).json({
      message: `Room changes rejected for ${hotel.name} and partner notified.`,
      hotel: normalizeHotelDoc(hotel, { includePrivateContact: true }),
    });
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
    await ensureExistingHotelsPartnerReady();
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

    invalidateHotelFiltersCache();
    if (approvalStatus === "approved") {
      upsertHotelVector(hotel).catch((err) =>
        logger.warn("Vector sync warning on approveHotel:", err?.message ?? err)
      );
    } else {
      removeHotelVector(hotelId).catch((err) =>
        logger.warn("Vector cleanup warning on unapproveHotel:", err?.message ?? err)
      );
    }

    res.status(200).json({
      message: `Hotel status updated to ${approvalStatus}`,
      hotel: normalizeHotelDoc(hotel, { includePrivateContact: true }),
    });
  } catch (error) {
    next(error);
  }
};

export const getAdminDashboardStats = async (
  _req: Request,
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

    if (bookings.length > 0) {
      await syncBookingLifecycleStatuses(bookings);
    }

    const now = new Date();
    let totalRevenue = 0;
    let ongoingCount = 0;
    let completedCount = 0;
    let canceledCount = 0;
    let pendingBankVerifyCount = 0;
    let proofSubmittedCount = 0;
    let pendingRefundCount = 0;
    let overduePayoutCount = 0;

    for (const b of bookings as any[]) {
      const amount = Number(b.finalAmount ?? b.payment) || 0;
      const netAmt = Number(b.hotelNetAmount) || 0;
      if (b.refundStatus === "Refund_Pending" && amount > 0) {
        pendingRefundCount += 1;
      }
      if (
        b.payoutStatus === "Overdue" &&
        netAmt > 0 &&
        amount > 0 &&
        !["Canceled", "No_Show", "Expired"].includes(b.status)
      ) {
        overduePayoutCount += 1;
      }
      if (
        b.status === "Canceled" ||
        b.status === "No_Show" ||
        b.status === "Expired"
      ) {
        canceledCount += 1;
        continue;
      }

      const isAwaitingVerification =
        b.status === "Pending_Payment" ||
        b.status === "Pending_Confirmation" ||
        b.paymentStatus === "Awaiting_Bank_Transfer" ||
        b.paymentStatus === "Proof_Submitted" ||
        b.paymentStatus === "Pending_WhatsApp";

      if (isAwaitingVerification) {
        pendingBankVerifyCount += 1;
        if (b.paymentStatus === "Proof_Submitted") {
          proofSubmittedCount += 1;
        }
        ongoingCount += 1;
        continue;
      }

      totalRevenue += amount;
      if (
        b.status === "Completed" ||
        (b.departureDate && new Date(b.departureDate) < now)
      ) {
        completedCount += 1;
      } else {
        ongoingCount += 1;
      }
    }

    res.status(200).json({
      hotelsCount,
      pendingHotelsCount,
      pendingPartnerAppsCount,
      totalBookings: bookings.length,
      totalRevenue: Math.round(totalRevenue * 100) / 100,
      ongoingCount,
      completedCount,
      canceledCount,
      pendingBankVerifyCount,
      proofSubmittedCount,
      pendingRefundCount,
      overduePayoutCount,
      whatsappPendingCount: pendingBankVerifyCount,
      unreadContactsCount,
    });
  } catch (error) {
    next(error);
  }
};
