import { NextFunction, Request, Response } from "express";
import Hotel, {
  buildDefaultRoomTypes,
  inferSmartTags,
  normalizeHotelDoc,
  normalizeRoomTypes,
} from "../infrastructure/schemas/Hotel";
import PartnerProfile from "../infrastructure/schemas/PartnerProfile";
import Booking from "../infrastructure/schemas/Booking";
import Offer from "../infrastructure/schemas/Offer";
import RoomBlock from "../infrastructure/schemas/RoomBlock";
import NotFoundError from "../domain/errors/not-found-error";
import ValidationError from "../domain/errors/validation-error";
import ForbiddenError from "../domain/errors/forbidden-error";
import {
  CreateHotelDTO,
  SubmitRoomChangesDTO,
  UpdateHotelDTO,
} from "../domain/dtos/hotel";
import { removeHotelVector, upsertHotelVector } from "./embedding";
import { invalidateHotelFiltersCache } from "./hotel-filters";
import {
  getAdminContactChannels,
  sendBookingEmail,
  syncBookingLifecycleStatuses,
} from "./booking-helpers";
import logger from "../infrastructure/logger";

export const getPartnerHotels = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const userId = (req as any)?.auth?.userId;
    const hotels = await Hotel.find({ ownerId: userId }).sort({ createdAt: -1 });
    res
      .status(200)
      .json(hotels.map((h) => normalizeHotelDoc(h, { includePrivateContact: true })));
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

    const partnerProfile = await PartnerProfile.findOne({ userId }).lean();
    const resolvedPayoutBank =
      data.payoutBankDetails?.accountNumber
        ? data.payoutBankDetails
        : (partnerProfile as any)?.payoutBankDetails?.accountNumber
        ? (partnerProfile as any).payoutBankDetails
        : data.payoutBankDetails;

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
      ownerId: userId,
      whatsappNumber: (
        data.whatsappNumber ||
        (partnerProfile as any)?.whatsappNumber ||
        ""
      ).replace(/[^0-9+]/g, ""),
      contactEmail: data.contactEmail || (partnerProfile as any)?.contactEmail || "",
      contactPhone: data.contactPhone || (partnerProfile as any)?.contactPhone || "",
      payoutBankDetails: resolvedPayoutBank,
      approvalStatus: "pending",
      isListed: true,
      commissionRate: null,
    });

    res
      .status(201)
      .json(normalizeHotelDoc(created, { includePrivateContact: true }));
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
    delete updatePayload.commissionRate;
    delete updatePayload.approvalStatus;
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
    // Any edit to hotel details requires StayLux Admin re-verification before going live.
    // (Live room availability & blackout blocks use separate endpoints and apply immediately.)
    updatePayload.approvalStatus = "pending";
    updatePayload.rejectionReason = "";

    const updated = await Hotel.findByIdAndUpdate(hotelId, updatePayload, {
      new: true,
    });

    invalidateHotelFiltersCache();
    removeHotelVector(hotelId).catch((err) =>
      logger.warn("Vector cleanup warning on updatePartnerHotel:", err?.message ?? err)
    );

    res.status(200).json({
      ...normalizeHotelDoc(updated, { includePrivateContact: true }),
      verificationRequired: true,
    });
  } catch (error) {
    next(error);
  }
};

export const submitPartnerRoomChanges = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const hotelId = req.params.id;
    const userId = (req as any)?.auth?.userId;
    const existing: any = await Hotel.findById(hotelId);
    if (!existing) {
      throw new NotFoundError("Hotel not found");
    }
    if (existing.ownerId !== userId) {
      throw new ForbiddenError(
        "You can only edit room categories and rooms for your own properties"
      );
    }

    const parsed = SubmitRoomChangesDTO.safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.errors
          .map((e) => `${e.path.join(".")}: ${e.message}`)
          .join(", ")
      );
    }

    const mode: "categories" | "rooms_only" =
      parsed.data.roomOrganizationMode === "rooms_only"
        ? "rooms_only"
        : "categories";
    const normalizedRooms = normalizeRoomTypes(
      parsed.data.roomTypes,
      existing.price || 100,
      mode
    );

    // If the hotel itself is still pending/rejected initial approval, update directly so Admin reviews the full property at once.
    // If the hotel is already approved & live, stage the room/category edits in pendingRoomChanges so the live listing stays bookable until Admin approves.
    if (existing.approvalStatus !== "approved") {
      existing.roomOrganizationMode = mode;
      existing.roomTypes = normalizedRooms;
      const minRoomPrice = Math.min(
        ...normalizedRooms
          .map((r: any) => Number(r.price) || 0)
          .filter((p: number) => p > 0)
      );
      if (minRoomPrice > 0) {
        existing.price = minRoomPrice;
      }
      existing.approvalStatus = "pending";
      existing.pendingRoomChanges = {
        status: "none",
        roomOrganizationMode: mode,
        roomTypes: [],
        note: "",
        rejectionReason: "",
        submittedAt: null,
        submittedBy: null,
        reviewedAt: null,
        reviewedBy: null,
      };
      await existing.save();

      res.status(200).json({
        message:
          "Rooms updated and included in your pending property submission for Admin approval.",
        hotel: normalizeHotelDoc(existing, { includePrivateContact: true }),
      });
      return;
    }

    existing.pendingRoomChanges = {
      status: "pending",
      roomOrganizationMode: mode,
      roomTypes: normalizedRooms,
      note: parsed.data.note || "",
      rejectionReason: "",
      submittedAt: new Date(),
      submittedBy: userId,
      reviewedAt: null,
      reviewedBy: null,
    };
    await existing.save();

    const adminChannels = await getAdminContactChannels();
    sendBookingEmail({
      to: adminChannels.adminEmail,
      subject: `Room & Category Update Request — ${existing.name}`,
      heading: "Hotel Partner Submitted Room / Category Changes for Approval",
      bookingRef: `ROOMS-${String(existing._id).slice(-6).toUpperCase()}`,
      hotelName: existing.name,
      roomName:
        mode === "rooms_only"
          ? `Rooms Only (${normalizedRooms.length} named room${
              normalizedRooms.length > 1 ? "s" : ""
            })`
          : `Categorized Rooms (${normalizedRooms.length} categor${
              normalizedRooms.length > 1 ? "ies" : "y"
            })`,
      roomsCount: normalizedRooms.reduce(
        (sum: number, r: any) => sum + (Number(r.totalRooms) || 0),
        0
      ),
      arrivalDate: new Date(),
      departureDate: new Date(),
      totalPrice: Math.min(
        ...normalizedRooms
          .map((r: any) => Number(r.price) || 0)
          .filter((p: number) => p > 0)
      ) || existing.price || 0,
      priceLabel: "Lowest Proposed Rate",
      statusLabel: "Pending Admin Approval",
      extraNote: parsed.data.note
        ? `Partner Note: ${parsed.data.note} — Review and approve or reject in Admin Console → Properties.`
        : "Review the side-by-side room/category changes in Admin Console → Properties.",
    }).catch(() => {});

    res.status(200).json({
      message:
        "Room & category changes submitted for StayLux Admin approval! Your current live rooms stay active until approved.",
      hotel: normalizeHotelDoc(existing, { includePrivateContact: true }),
    });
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

    await syncBookingLifecycleStatuses({ hotelId });
    const now = new Date();

    const [activeStays, unsettledPayouts] = await Promise.all([
      Booking.countDocuments({
        hotelId,
        status: { $in: ["Confirmed", "Checked_In", "Ongoing"] },
        departureDate: { $gte: now },
      }),
      Booking.countDocuments({
        hotelId,
        payoutStatus: { $in: ["Escrow_Held", "Payable", "Overdue"] },
      }),
    ]);

    if (activeStays > 0) {
      throw new ValidationError(
        `Cannot delete "${existing.name}" while ${activeStays} confirmed upcoming stay(s) exist. Pause the listing instead until guests have checked out.`
      );
    }
    if (unsettledPayouts > 0) {
      throw new ValidationError(
        `Cannot delete "${existing.name}" while ${unsettledPayouts} booking payout(s) are still pending settlement from StayLux Admin.`
      );
    }

    await Promise.all([
      Booking.updateMany(
        {
          hotelId,
          status: { $in: ["Pending_Payment", "Pending_Confirmation"] },
        },
        {
          $set: {
            status: "Canceled",
            paymentStatus: "Expired",
            payoutStatus: "Voided",
            commissionStatus: "Waived",
            canceledBy: "hotel",
            cancellationReason: "Property removed by hotel partner",
          },
        }
      ),
      RoomBlock.deleteMany({ hotelId }),
      Offer.updateMany({ hotelId }, { $set: { isActive: false } }),
      Hotel.findByIdAndDelete(hotelId),
    ]);

    invalidateHotelFiltersCache();
    removeHotelVector(hotelId).catch((err) =>
      logger.warn("Vector cleanup warning on deletePartnerHotel:", err?.message ?? err)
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

    invalidateHotelFiltersCache();
    if (existing.isListed && existing.approvalStatus === "approved") {
      upsertHotelVector(existing).catch(() => {});
    } else {
      removeHotelVector(hotelId).catch(() => {});
    }

    res
      .status(200)
      .json(normalizeHotelDoc(existing, { includePrivateContact: true }));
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

    if (bookings.length > 0) {
      await syncBookingLifecycleStatuses(bookings);
    }

    const now = new Date();
    let grossRevenue = 0;
    let netEarnings = 0;
    let totalCommissionDeducted = 0;
    let payoutEscrow = 0;
    let payoutPayable = 0;
    let payoutOverdue = 0;
    let payoutPaid = 0;
    let pendingConfirmCount = 0;
    let activeBookingsCount = 0;
    let completedCount = 0;
    let canceledCount = 0;

    for (const b of bookings as any[]) {
      const amount = Number(b.finalAmount ?? b.payment) || 0;
      const commAmount = Number(b.commissionAmount) || 0;
      const net =
        typeof b.hotelNetAmount === "number" && b.hotelNetAmount >= 0
          ? Number(b.hotelNetAmount)
          : Math.max(0, amount - commAmount);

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
        pendingConfirmCount += 1;
        activeBookingsCount += 1;
        continue;
      }

      grossRevenue += amount;
      netEarnings += net;
      totalCommissionDeducted += commAmount;

      if (amount <= 0 || net <= 0) {
        // $0 bookings never generate payable or overdue partner payouts
      } else {
        const pStatus = b.payoutStatus || "Escrow_Held";
        if (pStatus === "Paid_To_Hotel") {
          payoutPaid += net;
        } else if (pStatus === "Overdue") {
          payoutOverdue += net;
          payoutPayable += net;
        } else if (pStatus === "Payable") {
          payoutPayable += net;
        } else if (pStatus === "Escrow_Held") {
          payoutEscrow += net;
        }
      }

      if (
        b.status === "Completed" ||
        (b.departureDate && new Date(b.departureDate) < now)
      ) {
        completedCount += 1;
      } else {
        activeBookingsCount += 1;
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

    const round2 = (n: number) => Math.round(n * 100) / 100;

    res.status(200).json({
      hotelsCount: myHotels.length,
      approvedHotelsCount: myHotels.filter((h) => h.approvalStatus === "approved").length,
      pendingHotelsCount: myHotels.filter((h) => h.approvalStatus === "pending").length,
      totalRooms,
      totalBookings: bookings.length,
      grossRevenue: round2(grossRevenue),
      netEarnings: round2(netEarnings),
      commissionDeducted: round2(totalCommissionDeducted),
      commissionDue: round2(payoutPayable),
      commissionPaid: round2(payoutPaid),
      payoutEscrow: round2(payoutEscrow),
      payoutPayable: round2(payoutPayable),
      payoutOverdue: round2(payoutOverdue),
      payoutPaid: round2(payoutPaid),
      pendingConfirmCount,
      activeBookingsCount,
      completedCount,
      canceledCount,
    });
  } catch (error) {
    next(error);
  }
};
