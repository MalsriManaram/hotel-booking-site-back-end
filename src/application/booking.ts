import { Request, Response, NextFunction } from "express";
import mongoose from "mongoose";
import Booking from "../infrastructure/schemas/Booking";
import Hotel, { normalizeHotelDoc } from "../infrastructure/schemas/Hotel";
import { getPlatformSettings } from "../infrastructure/schemas/PlatformSettings";
import { CreateBookingDTO } from "../domain/dtos/booking";
import ValidationError from "../domain/errors/validation-error";
import NotFoundError from "../domain/errors/not-found-error";
import ForbiddenError from "../domain/errors/forbidden-error";
import { checkIsAdminRequest } from "../api/middlewares/authorization-middleware";
import Offer from "../infrastructure/schemas/Offer";
import { assertRoomAvailability, findMatchingRoomType } from "./availability";
import logger from "../infrastructure/logger";
import {
  FALLBACK_WHATSAPP_NUMBER,
  VALID_BOOKING_STATUSES,
  VALID_PAYMENT_STATUSES,
  buildWhatsAppOrderLink,
  evaluatePromoCode,
  generateBookingRef,
  sendBookingEmail,
  syncCommissionStatusForBooking,
  syncCompletedStatuses,
} from "./booking-helpers";

export { evaluatePromoCode } from "./booking-helpers";

// Per-hotel FIFO lock to prevent concurrent last-room overbooking (TOCTOU race)
const hotelBookingLocks = new Map<string, Promise<unknown>>();
async function withHotelBookingLock<T>(
  hotelId: string,
  task: () => Promise<T>
): Promise<T> {
  const prev = hotelBookingLocks.get(hotelId) || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current);
  hotelBookingLocks.set(hotelId, chained);

  await prev;
  try {
    return await task();
  } finally {
    release();
    if (hotelBookingLocks.get(hotelId) === chained) {
      hotelBookingLocks.delete(hotelId);
    }
  }
}

export const validatePromoEndpoint = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const {
      promoCode,
      subtotal = 0,
      roomType = "single",
      roomKey = "",
      nights = 1,
      hotelId = "",
    } = req.body;
    const evaluation = await evaluatePromoCode(
      String(promoCode || ""),
      Number(subtotal) || 0,
      String(roomType || "single"),
      Number(nights) || 1,
      hotelId ? String(hotelId) : undefined,
      roomKey ? String(roomKey) : undefined
    );
    if (!evaluation.valid) {
      res.status(400).json({
        valid: false,
        message: evaluation.reason || "Invalid promo code",
      });
      return;
    }
    res.status(200).json(evaluation);
  } catch (error) {
    next(error);
  }
};

export const createBooking = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const parsed = CreateBookingDTO.safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", ")
      );
    }

    const data = parsed.data;
    const userId = (req as any)?.auth?.userId;

    const hotelDoc = await Hotel.findById(data.hotelId);
    if (!hotelDoc) {
      throw new NotFoundError("Selected hotel does not exist");
    }
    if (
      (hotelDoc.approvalStatus && hotelDoc.approvalStatus !== "approved") ||
      hotelDoc.isListed === false
    ) {
      throw new ValidationError(
        "This hotel is not currently accepting online reservations."
      );
    }
    const hotel = normalizeHotelDoc(hotelDoc);

    const arrival = new Date(data.arrivalDate);
    const departure = new Date(data.departureDate);
    if (isNaN(arrival.getTime()) || isNaN(departure.getTime())) {
      throw new ValidationError("Invalid arrival or departure date");
    }

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    if (arrival < new Date(todayStart.getTime() - 43_200_000)) {
      throw new ValidationError("Arrival date cannot be in the past");
    }
    if (departure <= arrival) {
      throw new ValidationError("Departure date must be after arrival date");
    }

    const nights = Math.max(
      1,
      Math.ceil((departure.getTime() - arrival.getTime()) / 86_400_000)
    );

    const roomTypes = Array.isArray(hotel.roomTypes) ? hotel.roomTypes : [];
    if (roomTypes.length === 0) {
      throw new ValidationError(
        "This property currently has no active room categories available."
      );
    }
    const requestedRoomIdentifier = (data.roomKey || data.roomType || "").toLowerCase();
    const matchedRoom = findMatchingRoomType(roomTypes, requestedRoomIdentifier);
    if (!matchedRoom) {
      throw new ValidationError("Selected room category does not exist on this hotel");
    }

    const roomsCount = Math.max(1, Number(data.roomsCount) || 1);
    const normalizedRoomKey = matchedRoom.roomKey || matchedRoom.type;
    const subtotal =
      Math.round(
        nights * roomsCount * Number(matchedRoom.price || hotel.price) * 100
      ) / 100;

    const {
      created,
      promoEval,
      finalPrice,
      commissionRate,
      commissionAmount,
      hotelNetAmount,
      initialStatus,
      paymentMethod,
      hotelWhatsappClean,
      whatsappOrderUrl,
      bookingRef,
    } = await withHotelBookingLock(String(hotel._id), async () => {
      await assertRoomAvailability({
        hotelId: data.hotelId,
        roomTypes,
        matchedRoom,
        arrival,
        departure,
        roomsCount,
      });

      const promoEvalInner = await evaluatePromoCode(
        data.promoCode || "",
        subtotal,
        matchedRoom.type || normalizedRoomKey,
        nights,
        String(hotel._id),
        normalizedRoomKey
      );
      if (data.promoCode && !promoEvalInner.valid) {
        throw new ValidationError(promoEvalInner.reason || "Invalid promo code");
      }

      // Atomically reserve a redemption slot when promo has a maxUses cap
      let promoReserved = false;
      if (promoEvalInner.valid && promoEvalInner.code) {
        const claimed = await Offer.findOneAndUpdate(
          {
            code: promoEvalInner.code,
            isActive: true,
            $or: [
              { maxUses: null },
              { maxUses: { $exists: false } },
              { maxUses: { $lte: 0 } },
              { $expr: { $lt: ["$usedCount", "$maxUses"] } },
            ],
          },
          { $inc: { usedCount: 1 } },
          { new: true }
        );
        if (!claimed) {
          throw new ValidationError(
            `Promo code ${promoEvalInner.code} has reached its redemption limit.`
          );
        }
        promoReserved = true;
      }

      const finalPriceInner = Math.max(
        1,
        Math.round((subtotal - promoEvalInner.discountAmount) * 100) / 100
      );

      const platformSettings = await getPlatformSettings();
      const commissionRateInner =
        hotel.commissionRate !== null && hotel.commissionRate !== undefined
          ? Number(hotel.commissionRate)
          : Number(platformSettings.defaultCommissionRate ?? 10);
      const commissionAmountInner =
        Math.round(((finalPriceInner * commissionRateInner) / 100) * 100) / 100;
      const hotelNetAmountInner =
        Math.round(Math.max(0, finalPriceInner - commissionAmountInner) * 100) / 100;

      const bookingRefInner = generateBookingRef();
      const paymentMethodInner = data.paymentMethod || "whatsapp";
      const paymentStatus =
        paymentMethodInner === "pay_at_hotel" ? "Pay_At_Hotel" : "Pending_WhatsApp";
      const initialStatusInner =
        paymentMethodInner === "pay_at_hotel" ? "Confirmed" : "Pending_Confirmation";
      const initialCommissionStatus =
        initialStatusInner === "Confirmed" ? "Due" : "Pending";

      const hotelWhatsappCleanInner = (hotel.whatsappNumber || "").replace(/[^0-9]/g, "");
      const whatsappTargetNumber =
        hotelWhatsappCleanInner.length >= 7
          ? hotelWhatsappCleanInner
          : FALLBACK_WHATSAPP_NUMBER;

      const whatsappOrderUrlInner = buildWhatsAppOrderLink({
        targetWhatsappNumber: whatsappTargetNumber,
        bookingRef: bookingRefInner,
        hotelName: hotel.name,
        hotelLocation: hotel.location,
        roomName: matchedRoom.name,
        roomsCount,
        firstName: data.firstName,
        lastName: data.lastName,
        phone: data.phone,
        arrivalDate: arrival,
        departureDate: departure,
        nights,
        adults: data.adults,
        children: data.children,
        totalPrice: finalPriceInner,
        discountAmount: promoEvalInner.discountAmount,
        promoCode: promoEvalInner.valid ? promoEvalInner.code : undefined,
        specialRequests: data.specialRequests,
      });

      try {
        const createdDoc = await Booking.create({
          bookingRef: bookingRefInner,
          hotelId: data.hotelId,
          userId,
          firstName: data.firstName,
          lastName: data.lastName,
          email: data.email,
          phone: data.phone,
          arrivalDate: arrival,
          departureDate: departure,
          roomType: matchedRoom.type || normalizedRoomKey,
          roomKey: normalizedRoomKey,
          roomName: matchedRoom.name,
          roomsCount,
          adults: data.adults,
          children: data.children,
          specialRequests: data.specialRequests || "",
          promoCode: promoEvalInner.valid ? promoEvalInner.code : "",
          subtotalAmount: subtotal,
          discountAmount: promoEvalInner.discountAmount,
          discountFundedBy: promoEvalInner.valid ? promoEvalInner.fundedBy : "none",
          finalAmount: finalPriceInner,
          commissionRate: commissionRateInner,
          commissionAmount: commissionAmountInner,
          hotelNetAmount: hotelNetAmountInner,
          commissionStatus: initialCommissionStatus,
          payment: String(finalPriceInner),
          paymentMethod: paymentMethodInner,
          paymentStatus,
          whatsappTargetNumber,
          whatsappOrderUrl: whatsappOrderUrlInner,
          status: initialStatusInner,
          confirmedAt: initialStatusInner === "Confirmed" ? new Date() : null,
        });

        return {
          created: createdDoc,
          promoEval: promoEvalInner,
          finalPrice: finalPriceInner,
          commissionRate: commissionRateInner,
          commissionAmount: commissionAmountInner,
          hotelNetAmount: hotelNetAmountInner,
          initialStatus: initialStatusInner,
          paymentMethod: paymentMethodInner,
          hotelWhatsappClean: hotelWhatsappCleanInner,
          whatsappOrderUrl: whatsappOrderUrlInner,
          bookingRef: bookingRefInner,
        };
      } catch (createErr) {
        if (promoReserved && promoEvalInner.code) {
          Offer.updateOne(
            { code: promoEvalInner.code, usedCount: { $gt: 0 } },
            { $inc: { usedCount: -1 } }
          ).catch(() => {});
        }
        throw createErr;
      }
    });
    void promoEval;

    sendBookingEmail({
      to: data.email,
      subject: `StayLux Reservation (${bookingRef}) — ${hotel.name}`,
      heading: "Reservation Received",
      bookingRef,
      hotelName: hotel.name,
      roomName: matchedRoom.name,
      roomsCount,
      arrivalDate: arrival,
      departureDate: departure,
      totalPrice: finalPrice,
      whatsappUrl: whatsappOrderUrl,
      statusLabel:
        paymentMethod === "whatsapp"
          ? `Awaiting Confirmation via ${hotel.name}'s WhatsApp`
          : "Confirmed — Pay at Property",
    }).catch((err) =>
      logger.warn("Guest booking email skipped:", err?.message ?? err)
    );

    if (hotel.contactEmail) {
      sendBookingEmail({
        to: hotel.contactEmail,
        subject: `New StayLux Booking (${bookingRef}) — ${data.firstName} ${data.lastName}`,
        heading: "New Guest Reservation Alert",
        bookingRef,
        hotelName: hotel.name,
        roomName: matchedRoom.name,
        roomsCount,
        arrivalDate: arrival,
        departureDate: departure,
        totalPrice: finalPrice,
        statusLabel: `${initialStatus} (Guest: ${data.firstName} ${data.lastName}, ${data.phone})`,
        extraNote: `Platform commission (${commissionRate}%): $${commissionAmount} USD • Hotel Net: $${hotelNetAmount} USD. Manage this booking in your StayLux Hotel Partner Portal.`,
      }).catch((err) =>
        logger.warn("Hotel partner alert email skipped:", err?.message ?? err)
      );
    }

    res.status(201).json({
      message: "Booking created successfully",
      booking: created,
      whatsappOrderUrl,
      hotelWhatsappRouted: hotelWhatsappClean.length >= 7,
    });
  } catch (error) {
    next(error);
  }
};

export const getBookingsbyHotelId = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { id } = req.params;
    await syncCompletedStatuses({ hotelId: id });
    const bookings = await Booking.find({ hotelId: id }).sort({ createdAt: -1 });
    res.status(200).json({ bookings });
  } catch (error) {
    next(error);
  }
};

export const getPartnerBookings = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const userId = (req as any)?.auth?.userId;
    const myHotels = await Hotel.find({ ownerId: userId }, { _id: 1 });
    const hotelIds = myHotels.map((h) => h._id);

    if (hotelIds.length === 0) {
      res.status(200).json({ bookings: [] });
      return;
    }

    await syncCompletedStatuses({ hotelId: { $in: hotelIds } });

    const bookings = await Booking.find({ hotelId: { $in: hotelIds } })
      .populate({ path: "hotelId", model: "Hotel" })
      .sort({ createdAt: -1 });

    res.status(200).json({ bookings });
  } catch (error) {
    next(error);
  }
};

export const getBookingsbyUserId = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { id } = req.params;
    const requesterId = (req as any)?.auth?.userId;
    const adminAllowed = await checkIsAdminRequest(req);

    if (requesterId !== id && !adminAllowed) {
      throw new ForbiddenError("You can only view your own bookings");
    }

    await syncCompletedStatuses({ userId: id });

    const bookings = await Booking.find({ userId: id })
      .populate({ path: "hotelId", model: "Hotel" })
      .sort({ createdAt: -1 });

    res.status(200).json({ bookings: bookings || [] });
  } catch (error) {
    next(error);
  }
};

export const cancelBooking = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { bookingId, reason = "" } = req.body;
    if (!bookingId || !mongoose.Types.ObjectId.isValid(String(bookingId))) {
      throw new ValidationError("Valid bookingId is required");
    }
    const requesterId = (req as any)?.auth?.userId;
    const adminAllowed = await checkIsAdminRequest(req);

    const booking: any = await Booking.findById(bookingId).populate({
      path: "hotelId",
      model: "Hotel",
    });

    if (!booking) {
      throw new NotFoundError("Booking not found");
    }

    const hotelObj: any = booking.hotelId;
    const isHotelOwner = Boolean(
      hotelObj?.ownerId && hotelObj.ownerId === requesterId
    );

    if (booking.userId !== requesterId && !adminAllowed && !isHotelOwner) {
      throw new ForbiddenError("You are not authorized to cancel this booking");
    }

    if (booking.status === "Canceled") {
      throw new ValidationError("Booking is already canceled");
    }

    booking.status = "Canceled";
    booking.adminConfirmed = false;
    booking.canceledBy = adminAllowed
      ? "admin"
      : isHotelOwner
      ? "hotel"
      : "guest";
    booking.cancellationReason = String(reason || "").slice(0, 500);
    syncCommissionStatusForBooking(booking);
    await booking.save();

    sendBookingEmail({
      to: booking.email,
      subject: `StayLux Booking Canceled (${booking.bookingRef || booking._id})`,
      heading: "Reservation Canceled",
      bookingRef: booking.bookingRef || String(booking._id),
      hotelName: hotelObj?.name || "StayLux Property",
      roomName: booking.roomName || booking.roomType,
      roomsCount: booking.roomsCount || 1,
      arrivalDate: new Date(booking.arrivalDate),
      departureDate: new Date(booking.departureDate),
      totalPrice: booking.finalAmount || booking.payment,
      statusLabel: `Canceled (by ${booking.canceledBy})`,
      extraNote: booking.cancellationReason
        ? `Reason: ${booking.cancellationReason}`
        : undefined,
    }).catch((err) =>
      logger.warn("Cancellation email skipped:", err?.message ?? err)
    );

    res.status(200).json({ message: "Booking successfully canceled", booking });
  } catch (error) {
    next(error);
  }
};

export const getAllBookings = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    await syncCompletedStatuses({});
    const bookings = await Booking.find()
      .populate({ path: "hotelId", model: "Hotel" })
      .sort({ createdAt: -1 });

    res.status(200).json({ bookings });
  } catch (error) {
    next(error);
  }
};

export const updateBookingStatusAdmin = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { id } = req.params;
    const adminUserId = (req as any)?.auth?.userId || null;
    const { status, paymentStatus, cancellationReason, adminConfirmed } =
      req.body;

    const booking: any = await Booking.findById(id);
    if (!booking) {
      throw new NotFoundError("Booking not found");
    }

    if (
      status &&
      (VALID_BOOKING_STATUSES as readonly string[]).includes(status)
    ) {
      booking.status = status;
      if (status === "Confirmed" && !booking.confirmedAt) {
        booking.confirmedAt = new Date();
      }
      if (status === "Canceled" || status === "No_Show") {
        booking.canceledBy = "admin";
        booking.adminConfirmed = false;
        booking.adminConfirmedAt = null;
        if (cancellationReason) {
          booking.cancellationReason = String(cancellationReason);
        }
      } else if (
        ["Confirmed", "Checked_In", "Completed"].includes(status) &&
        adminConfirmed !== false
      ) {
        booking.adminConfirmed = true;
        booking.adminConfirmedAt = booking.adminConfirmedAt || new Date();
        booking.adminConfirmedBy = adminUserId;
      }
      syncCommissionStatusForBooking(booking);
    }

    if (
      paymentStatus &&
      (VALID_PAYMENT_STATUSES as readonly string[]).includes(paymentStatus)
    ) {
      booking.paymentStatus = paymentStatus;
      if (
        paymentStatus === "Paid" &&
        booking.status !== "Canceled" &&
        booking.status !== "No_Show" &&
        adminConfirmed !== false
      ) {
        booking.adminConfirmed = true;
        booking.adminConfirmedAt = booking.adminConfirmedAt || new Date();
        booking.adminConfirmedBy = adminUserId;
      }
    }

    if (typeof adminConfirmed === "boolean") {
      if (
        adminConfirmed &&
        (booking.status === "Canceled" || booking.status === "No_Show")
      ) {
        throw new ValidationError(
          "Cannot confirm a canceled or no-show booking"
        );
      }
      booking.adminConfirmed = adminConfirmed;
      booking.adminConfirmedAt = adminConfirmed ? new Date() : null;
      booking.adminConfirmedBy = adminConfirmed ? adminUserId : null;
      if (adminConfirmed && booking.status === "Pending_Confirmation") {
        booking.status = "Confirmed";
        booking.confirmedAt = booking.confirmedAt || new Date();
        syncCommissionStatusForBooking(booking);
      }
    }

    await booking.save();
    res.status(200).json({ message: "Booking updated", booking });
  } catch (error) {
    next(error);
  }
};

export const updateBookingStatusPartner = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { id } = req.params;
    const userId = (req as any)?.auth?.userId;
    const { status, paymentStatus, cancellationReason } = req.body;

    const booking: any = await Booking.findById(id).populate({
      path: "hotelId",
      model: "Hotel",
    });
    if (!booking) {
      throw new NotFoundError("Booking not found");
    }

    const hotelObj: any = booking.hotelId;
    if (!hotelObj || hotelObj.ownerId !== userId) {
      throw new ForbiddenError(
        "You can only manage reservations for your own hotels"
      );
    }

    const previousStatus = booking.status;

    if (status && (VALID_BOOKING_STATUSES as readonly string[]).includes(status)) {
      booking.status = status;
      if (status === "Confirmed" && !booking.confirmedAt) {
        booking.confirmedAt = new Date();
      }
      if (status === "Canceled" || status === "No_Show") {
        booking.canceledBy = "hotel";
        booking.cancellationReason = String(
          cancellationReason ||
            (status === "No_Show" ? "Guest no-show" : "Canceled by hotel")
        );
      }
      syncCommissionStatusForBooking(booking);
    }

    if (
      paymentStatus &&
      (VALID_PAYMENT_STATUSES as readonly string[]).includes(paymentStatus)
    ) {
      booking.paymentStatus = paymentStatus;
    }

    await booking.save();

    if (
      status &&
      status !== previousStatus &&
      (status === "Confirmed" || status === "Canceled" || status === "No_Show")
    ) {
      sendBookingEmail({
        to: booking.email,
        subject: `StayLux Booking ${status} (${booking.bookingRef || booking._id}) — ${hotelObj.name}`,
        heading:
          status === "Confirmed"
            ? "Your Hotel Confirmed Your Reservation!"
            : `Reservation Marked as ${status}`,
        bookingRef: booking.bookingRef || String(booking._id),
        hotelName: hotelObj.name,
        roomName: booking.roomName || booking.roomType,
        roomsCount: booking.roomsCount || 1,
        arrivalDate: new Date(booking.arrivalDate),
        departureDate: new Date(booking.departureDate),
        totalPrice: booking.finalAmount || booking.payment,
        statusLabel: status,
        extraNote:
          status === "Canceled" || status === "No_Show"
            ? `Updated by ${hotelObj.name}${
                booking.cancellationReason
                  ? `: ${booking.cancellationReason}`
                  : ""
              }. If you believe this was an error, please reply or contact StayLux support.`
            : `Your stay at ${hotelObj.name} is officially confirmed!`,
      }).catch(() => {});
    }

    res.status(200).json({ message: "Reservation updated", booking });
  } catch (error) {
    next(error);
  }
};
