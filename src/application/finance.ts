import { Request, Response, NextFunction } from "express";
import Booking from "../infrastructure/schemas/Booking";
import Hotel from "../infrastructure/schemas/Hotel";
import {
  getPlatformSettings,
  invalidatePlatformSettingsCache,
  PlatformAiMode,
} from "../infrastructure/schemas/PlatformSettings";
import {
  getDailyAiUsage,
  isGeminiConfigured,
  resolveEffectiveAiConfig,
} from "./gemini";
import NotFoundError from "../domain/errors/not-found-error";
import ValidationError from "../domain/errors/validation-error";

function round2(n: number) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function getBookingFinancials(b: any, fallbackRate: number) {
  const finalAmt = Number(b.finalAmount ?? b.payment) || 0;
  const rate =
    b.commissionRate !== undefined && b.commissionRate !== null
      ? Number(b.commissionRate)
      : fallbackRate;
  const commAmt =
    b.commissionAmount !== undefined && b.commissionAmount !== null && b.commissionAmount > 0
      ? Number(b.commissionAmount)
      : round2((finalAmt * rate) / 100);
  const netAmt =
    b.hotelNetAmount !== undefined && b.hotelNetAmount !== null && b.hotelNetAmount > 0
      ? Number(b.hotelNetAmount)
      : round2(Math.max(0, finalAmt - commAmt));

  let commStatus: string = b.commissionStatus || "Pending";
  if (!b.commissionStatus) {
    if (b.status === "Canceled" || b.status === "No_Show") commStatus = "Waived";
    else if (["Confirmed", "Checked_In", "Ongoing", "Completed"].includes(b.status))
      commStatus = "Due";
    else commStatus = "Pending";
  }

  return { finalAmt, rate, commAmt, netAmt, commStatus };
}

export const getPartnerFinanceSummary = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const userId = (req as any)?.auth?.userId;
    const [settings, hotels] = await Promise.all([
      getPlatformSettings(),
      Hotel.find({ ownerId: userId }).sort({ createdAt: -1 }),
    ]);

    const defaultRate = Number(settings.defaultCommissionRate ?? 10);
    const hotelIds = hotels.map((h) => h._id);
    const bookings =
      hotelIds.length > 0
        ? await Booking.find({ hotelId: { $in: hotelIds } })
            .populate({ path: "hotelId", model: "Hotel", select: "name location commissionRate" })
            .sort({ createdAt: -1 })
        : [];

    let grossRevenue = 0;
    let commissionPending = 0;
    let commissionDue = 0;
    let commissionPaid = 0;
    let commissionWaived = 0;
    let netHotelEarnings = 0;

    const byHotel = new Map<string, any>();
    for (const h of hotels) {
      byHotel.set(String(h._id), {
        hotelId: String(h._id),
        hotelName: h.name,
        location: h.location,
        effectiveCommissionRate:
          h.commissionRate !== null && h.commissionRate !== undefined
            ? Number(h.commissionRate)
            : defaultRate,
        isCustomRate: h.commissionRate !== null && h.commissionRate !== undefined,
        bookingsCount: 0,
        grossRevenue: 0,
        commissionDue: 0,
        commissionPaid: 0,
        netEarnings: 0,
      });
    }

    const ledger = bookings.map((b: any) => {
      const hId = String(b.hotelId?._id || b.hotelId);
      const { finalAmt, rate, commAmt, netAmt, commStatus } = getBookingFinancials(
        b,
        defaultRate
      );
      const row = byHotel.get(hId);

      if (b.status !== "Canceled" && b.status !== "No_Show") {
        grossRevenue += finalAmt;
        netHotelEarnings += netAmt;
        if (row) {
          row.bookingsCount += 1;
          row.grossRevenue = round2(row.grossRevenue + finalAmt);
          row.netEarnings = round2(row.netEarnings + netAmt);
        }
      }

      if (commStatus === "Pending") commissionPending += commAmt;
      else if (commStatus === "Due") {
        commissionDue += commAmt;
        if (row) row.commissionDue = round2(row.commissionDue + commAmt);
      } else if (commStatus === "Paid") {
        commissionPaid += commAmt;
        if (row) row.commissionPaid = round2(row.commissionPaid + commAmt);
      } else if (commStatus === "Waived") {
        commissionWaived += commAmt;
      }

      return {
        _id: b._id,
        bookingRef: b.bookingRef,
        hotelName: b.hotelId?.name || "Property",
        guestName: `${b.firstName} ${b.lastName}`,
        roomName: b.roomName || b.roomType,
        roomsCount: b.roomsCount || 1,
        arrivalDate: b.arrivalDate,
        departureDate: b.departureDate,
        status: b.status,
        paymentStatus: b.paymentStatus,
        promoCode: b.promoCode || "",
        discountAmount: Number(b.discountAmount) || 0,
        finalAmount: finalAmt,
        commissionRate: rate,
        commissionAmount: commAmt,
        hotelNetAmount: netAmt,
        commissionStatus: commStatus,
        commissionPaidAt: b.commissionPaidAt,
        settlementReference: b.settlementReference || "",
        createdAt: b.createdAt,
      };
    });

    res.status(200).json({
      defaultCommissionRate: defaultRate,
      totals: {
        grossRevenue: round2(grossRevenue),
        netHotelEarnings: round2(netHotelEarnings),
        commissionPending: round2(commissionPending),
        commissionDue: round2(commissionDue),
        commissionPaid: round2(commissionPaid),
        commissionWaived: round2(commissionWaived),
      },
      hotels: Array.from(byHotel.values()),
      ledger,
    });
  } catch (error) {
    next(error);
  }
};

export const getAdminFinanceSummary = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const [settings, hotels, bookings] = await Promise.all([
      getPlatformSettings(),
      Hotel.find().sort({ createdAt: -1 }),
      Booking.find()
        .populate({ path: "hotelId", model: "Hotel", select: "name location ownerId commissionRate" })
        .sort({ createdAt: -1 }),
    ]);

    const defaultRate = Number(settings.defaultCommissionRate ?? 10);

    let grossVolume = 0;
    let commissionPending = 0;
    let commissionDue = 0;
    let commissionCollected = 0;
    let commissionWaived = 0;

    const byHotel = new Map<string, any>();
    for (const h of hotels) {
      byHotel.set(String(h._id), {
        hotelId: String(h._id),
        hotelName: h.name,
        location: h.location,
        ownerId: h.ownerId || null,
        customCommissionRate: h.commissionRate ?? null,
        effectiveCommissionRate:
          h.commissionRate !== null && h.commissionRate !== undefined
            ? Number(h.commissionRate)
            : defaultRate,
        bookingsCount: 0,
        grossVolume: 0,
        commissionPending: 0,
        commissionDue: 0,
        commissionCollected: 0,
      });
    }

    const ledger = bookings.map((b: any) => {
      const hId = String(b.hotelId?._id || b.hotelId);
      const { finalAmt, rate, commAmt, netAmt, commStatus } = getBookingFinancials(
        b,
        defaultRate
      );
      const row = byHotel.get(hId);

      if (b.status !== "Canceled" && b.status !== "No_Show") {
        grossVolume += finalAmt;
        if (row) {
          row.bookingsCount += 1;
          row.grossVolume = round2(row.grossVolume + finalAmt);
        }
      }

      if (commStatus === "Pending") {
        commissionPending += commAmt;
        if (row) row.commissionPending = round2(row.commissionPending + commAmt);
      } else if (commStatus === "Due") {
        commissionDue += commAmt;
        if (row) row.commissionDue = round2(row.commissionDue + commAmt);
      } else if (commStatus === "Paid") {
        commissionCollected += commAmt;
        if (row) row.commissionCollected = round2(row.commissionCollected + commAmt);
      } else if (commStatus === "Waived") {
        commissionWaived += commAmt;
      }

      return {
        _id: b._id,
        bookingRef: b.bookingRef,
        hotelId: hId,
        hotelName: b.hotelId?.name || "Deleted Property",
        guestName: `${b.firstName} ${b.lastName}`,
        roomName: b.roomName || b.roomType,
        roomsCount: b.roomsCount || 1,
        arrivalDate: b.arrivalDate,
        departureDate: b.departureDate,
        status: b.status,
        paymentStatus: b.paymentStatus,
        finalAmount: finalAmt,
        commissionRate: rate,
        commissionAmount: commAmt,
        hotelNetAmount: netAmt,
        commissionStatus: commStatus,
        commissionPaidAt: b.commissionPaidAt,
        settlementReference: b.settlementReference || "",
        createdAt: b.createdAt,
      };
    });

    res.status(200).json({
      defaultCommissionRate: defaultRate,
      totals: {
        grossVolume: round2(grossVolume),
        commissionPending: round2(commissionPending),
        commissionDue: round2(commissionDue),
        commissionCollected: round2(commissionCollected),
        commissionWaived: round2(commissionWaived),
      },
      hotels: Array.from(byHotel.values()),
      ledger: ledger.slice(0, 100),
    });
  } catch (error) {
    next(error);
  }
};

export const updatePlatformCommissionSettings = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const rate = Number(req.body?.defaultCommissionRate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 50) {
      throw new ValidationError(
        "Default commission rate must be between 0% and 50%"
      );
    }

    const settings = await getPlatformSettings();
    settings.defaultCommissionRate = round2(rate);
    settings.updatedBy = (req as any)?.auth?.userId || null;
    await settings.save();

    res.status(200).json({
      message: `Platform default commission updated to ${settings.defaultCommissionRate}%`,
      settings,
    });
  } catch (error) {
    next(error);
  }
};

export const updateHotelCommissionRate = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { hotelId } = req.params;
    const raw = req.body?.commissionRate;

    const hotel = await Hotel.findById(hotelId);
    if (!hotel) {
      throw new NotFoundError("Hotel not found");
    }

    if (raw === null || raw === "" || raw === undefined) {
      hotel.commissionRate = null;
    } else {
      const rate = Number(raw);
      if (!Number.isFinite(rate) || rate < 0 || rate > 50) {
        throw new ValidationError("Hotel commission rate must be between 0% and 50%");
      }
      hotel.commissionRate = round2(rate);
    }

    await hotel.save();
    res.status(200).json({
      message:
        hotel.commissionRate === null
          ? `${hotel.name} reset to platform default commission rate`
          : `${hotel.name} commission rate set to ${hotel.commissionRate}%`,
      hotelId: hotel._id,
      commissionRate: hotel.commissionRate,
    });
  } catch (error) {
    next(error);
  }
};

export const settleSingleBookingCommission = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { id } = req.params;
    const {
      commissionStatus = "Paid",
      settlementReference = "",
    } = req.body;

    if (!["Pending", "Due", "Paid", "Waived"].includes(commissionStatus)) {
      throw new ValidationError("Invalid commissionStatus");
    }

    const booking: any = await Booking.findById(id);
    if (!booking) {
      throw new NotFoundError("Booking not found");
    }

    booking.commissionStatus = commissionStatus;
    booking.settlementReference = String(settlementReference || "");
    booking.commissionPaidAt = commissionStatus === "Paid" ? new Date() : null;
    await booking.save();

    res.status(200).json({
      message: `Commission marked as ${commissionStatus}`,
      booking,
    });
  } catch (error) {
    next(error);
  }
};

export const settleHotelDueCommissions = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { hotelId } = req.params;
    const settlementReference = String(
      req.body?.settlementReference || `SETTLE-${Date.now()}`
    );

    const hotel = await Hotel.findById(hotelId);
    if (!hotel) {
      throw new NotFoundError("Hotel not found");
    }

    const result = await Booking.updateMany(
      { hotelId, commissionStatus: "Due" },
      {
        $set: {
          commissionStatus: "Paid",
          commissionPaidAt: new Date(),
          settlementReference,
        },
      }
    );

    res.status(200).json({
      message: `Settled ${result.modifiedCount} due booking commission(s) for ${hotel.name}`,
      modifiedCount: result.modifiedCount,
      settlementReference,
    });
  } catch (error) {
    next(error);
  }
};

const VALID_AI_MODES: PlatformAiMode[] = ["auto", "minimal", "full", "off"];

export const getAdminAiSettings = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const config = await resolveEffectiveAiConfig();
    res.status(200).json({
      aiMode: config.configuredMode,
      effectiveMode: config.effectiveMode,
      dailyAiCallLimit: config.dailyAiCallLimit,
      geminiKeyConfigured: isGeminiConfigured(),
      usage: config.usage,
    });
  } catch (error) {
    next(error);
  }
};

export const updateAdminAiSettings = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const settings: any = await getPlatformSettings();

    if (req.body?.aiMode !== undefined) {
      const mode = String(req.body.aiMode).trim().toLowerCase() as PlatformAiMode;
      if (!VALID_AI_MODES.includes(mode)) {
        throw new ValidationError(
          `aiMode must be one of: ${VALID_AI_MODES.join(", ")}`
        );
      }
      settings.aiMode = mode;
    }

    if (req.body?.dailyAiCallLimit !== undefined) {
      const limit = Number(req.body.dailyAiCallLimit);
      if (!Number.isFinite(limit) || limit < 0 || limit > 50000) {
        throw new ValidationError(
          "dailyAiCallLimit must be a number between 0 (unlimited) and 50,000"
        );
      }
      settings.dailyAiCallLimit = Math.floor(limit);
    }

    settings.updatedBy = (req as any)?.auth?.userId || null;
    await settings.save();
    invalidatePlatformSettingsCache();

    const usage = getDailyAiUsage(settings.dailyAiCallLimit);
    res.status(200).json({
      message: `AI budget mode updated to "${settings.aiMode}"`,
      aiMode: settings.aiMode,
      effectiveMode:
        settings.aiMode === "off" || usage.budgetExhausted
          ? "off"
          : settings.aiMode,
      dailyAiCallLimit: settings.dailyAiCallLimit,
      geminiKeyConfigured: isGeminiConfigured(),
      usage,
    });
  } catch (error) {
    next(error);
  }
};
