import { Request, Response, NextFunction } from "express";
import mongoose from "mongoose";
import Booking from "../infrastructure/schemas/Booking";
import Hotel, { normalizeHotelDoc } from "../infrastructure/schemas/Hotel";
import PartnerProfile from "../infrastructure/schemas/PartnerProfile";
import { getCachedPlatformSettings } from "../infrastructure/schemas/PlatformSettings";
import { CreateBookingDTO } from "../domain/dtos/booking";
import ValidationError from "../domain/errors/validation-error";
import NotFoundError from "../domain/errors/not-found-error";
import ForbiddenError from "../domain/errors/forbidden-error";
import {
  checkIsAdminRequest,
  getUserRole,
} from "../api/middlewares/authorization-middleware";
import { clerkClient } from "@clerk/express";
import Offer from "../infrastructure/schemas/Offer";
import {
  assertRoomAvailability,
  findMatchingRoomType,
  startOfDay,
} from "./availability";
import logger from "../infrastructure/logger";
import {
  VALID_BOOKING_STATUSES,
  VALID_PAYMENT_STATUSES,
  buildAdminGuestConfirmationWhatsAppLink,
  buildAdminPaymentProofWhatsAppLink,
  computePayoutSchedule,
  evaluatePromoCode,
  generateBookingRef,
  getAdminContactChannels,
  parseMoney,
  sanitizeBookingForPartner,
  sendBookingEmail,
  syncBookingLifecycleStatuses,
  syncCommissionStatusForBooking,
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
    const userId = (req as any)?.auth?.userId;
    const role = await getUserRole(req);

    if (role === "admin") {
      throw new ForbiddenError(
        "Administrator accounts cannot book hotels. Please use a separate Traveler account to place a reservation."
      );
    }
    if (role === "hotel_partner") {
      throw new ForbiddenError(
        "Hotel Partner accounts cannot book hotels. Please sign in with a separate Traveler account to place a reservation."
      );
    }
    if (userId) {
      try {
        const clerkUser = await clerkClient.users.getUser(userId);
        if (clerkUser?.unsafeMetadata?.intendedRole === "hotel_partner") {
          throw new ForbiddenError(
            "Hotel Partner accounts cannot book hotels. Please sign in with a separate Traveler account to place a reservation."
          );
        }
      } catch (roleCheckErr) {
        if (roleCheckErr instanceof ForbiddenError) throw roleCheckErr;
      }
    }

    const parsed = CreateBookingDTO.safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", ")
      );
    }

    const data = parsed.data;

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
    const hotel = normalizeHotelDoc(hotelDoc, { includePrivateContact: true });

    const arrival = startOfDay(data.arrivalDate);
    const departure = startOfDay(data.departureDate);
    if (isNaN(arrival.getTime()) || isNaN(departure.getTime())) {
      throw new ValidationError("Invalid arrival or departure date");
    }

    const todayStart = startOfDay(new Date());
    // Allow 14h tolerance so guests in any timezone (UTC-12 to UTC+14) can book same-day check-in
    if (arrival < new Date(todayStart.getTime() - 50_400_000)) {
      throw new ValidationError("Arrival date cannot be in the past");
    }
    if (departure <= arrival) {
      throw new ValidationError("Departure date must be after arrival date");
    }

    const nights = Math.max(
      1,
      Math.round((departure.getTime() - arrival.getTime()) / 86_400_000)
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

    const [platformSettings, adminChannels] = await Promise.all([
      getCachedPlatformSettings(),
      getAdminContactChannels(),
    ]);

    const holdHours = Math.max(1, Number(platformSettings.paymentHoldHours ?? 12));
    // Always compute hold expiry from exact UTC now + holdHours so server vs user
    // timezone differences never clamp same-day bookings into the past.
    const paymentExpiresAt = new Date(Date.now() + holdHours * 3_600_000);

    const { created, adminWhatsappUrl } = await withHotelBookingLock(
      String(hotel._id),
      async () => {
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

        const commissionRateInner =
          hotel.commissionRate !== null && hotel.commissionRate !== undefined
            ? Number(hotel.commissionRate)
            : Number(platformSettings.defaultCommissionRate ?? 10);
        const commissionAmountInner =
          Math.round(((finalPriceInner * commissionRateInner) / 100) * 100) / 100;
        const hotelNetAmountInner =
          Math.round(Math.max(0, finalPriceInner - commissionAmountInner) * 100) / 100;

        const bookingRefInner = generateBookingRef();
        const adminWaUrl = buildAdminPaymentProofWhatsAppLink({
          adminWhatsappDigits: adminChannels.adminWhatsappDigits,
          bookingRef: bookingRefInner,
          hotelName: hotel.name,
          hotelLocation: hotel.location,
          roomName: matchedRoom.name,
          roomsCount,
          firstName: data.firstName,
          lastName: data.lastName,
          arrivalDate: arrival,
          departureDate: departure,
          nights,
          totalPrice: finalPriceInner,
          discountAmount: promoEvalInner.discountAmount,
          promoCode: promoEvalInner.valid ? promoEvalInner.code : undefined,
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
            commissionStatus: "Pending",
            payoutStatus: "Pending_Payment",
            payment: String(finalPriceInner),
            paymentMethod: "bank_transfer",
            paymentStatus: "Awaiting_Bank_Transfer",
            paymentExpiresAt,
            whatsappTargetNumber: adminChannels.adminWhatsappDigits,
            whatsappOrderUrl: adminWaUrl,
            status: "Pending_Payment",
            adminConfirmed: false,
          });

          return {
            created: createdDoc,
            adminWhatsappUrl: adminWaUrl,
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
      }
    );

    // Per Admin-Mediated workflow: NO "Booking Confirmed" email is sent at creation.
    // Official confirmation email is triggered ONLY after Admin manually verifies the bank transfer.

    res.status(201).json({
      message:
        "Reservation held for bank transfer. Complete payment within the hold window and submit proof to StayLux Admin.",
      booking: created,
      bankDetails: platformSettings.bankDetails,
      paymentHoldHours: holdHours,
      freeCancellationDays: platformSettings.freeCancellationDays,
      adminWhatsappUrl,
      adminSupportEmail: adminChannels.adminEmail,
    });
  } catch (error) {
    next(error);
  }
};

export const submitPaymentProof = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { id } = req.params;
    const userId = (req as any)?.auth?.userId;

    const paymentReference = String(req.body?.paymentReference || "").trim().slice(0, 120);
    const paymentProofImage = String(req.body?.paymentProofImage || "").trim();

    if (!paymentProofImage) {
      throw new ValidationError(
        "A bank transfer slip image is required. Please upload a photo or screenshot of your payment slip."
      );
    }
    if (
      !/^(?:https?:\/\/|data:image\/(?:png|jpe?g|webp|gif|avif);base64,)/i.test(
        paymentProofImage
      )
    ) {
      throw new ValidationError("Invalid payment slip image format");
    }

    const booking: any = await Booking.findById(id).populate({
      path: "hotelId",
      model: "Hotel",
      select: "name location",
    });
    if (!booking) {
      throw new NotFoundError("Booking not found");
    }
    if (booking.userId !== userId) {
      throw new ForbiddenError("You can only submit payment proof for your own bookings");
    }
    if (["Canceled", "Expired", "No_Show"].includes(booking.status)) {
      throw new ValidationError("This booking is no longer active.");
    }
    if (booking.paymentStatus === "Paid" || booking.adminConfirmed) {
      throw new ValidationError("This booking payment has already been verified.");
    }

    const now = new Date();
    const isResubmission =
      booking.paymentStatus === "Resubmission_Required" ||
      booking.paymentStatus === "Proof_Submitted";

    // Enforce 12-hour deadline for awaiting transfer and rejected-slip resubmissions
    if (
      booking.paymentExpiresAt &&
      new Date(booking.paymentExpiresAt) < now &&
      booking.paymentStatus !== "Proof_Submitted"
    ) {
      booking.status = "Canceled";
      booking.paymentStatus = "Expired";
      booking.payoutStatus = "Voided";
      booking.payoutDueDate = null;
      booking.commissionStatus = "Waived";
      booking.canceledBy = "system";
      booking.cancellationReason =
        booking.paymentStatus === "Resubmission_Required"
          ? "Canceled automatically: corrected bank slip was not resubmitted within 12 hours."
          : "Canceled automatically: unpaid bank transfer hold expired after 12 hours.";
      await booking.save();

      if (booking.promoCode) {
        Offer.updateOne(
          { code: booking.promoCode, usedCount: { $gt: 0 } },
          { $inc: { usedCount: -1 } }
        ).catch(() => {});
      }

      throw new ValidationError(
        "The 12-hour bank slip submission window has expired and this reservation has been automatically canceled."
      );
    }

    if (booking.paymentStatus === "Resubmission_Required") {
      booking.paymentReference = paymentReference;
      booking.paymentProofImage = paymentProofImage || "";
    } else {
      booking.paymentReference = paymentReference || booking.paymentReference;
      if (paymentProofImage) {
        booking.paymentProofImage = paymentProofImage;
      }
    }
    booking.paymentProofSubmittedAt = now;
    booking.paymentProofSource = "website";
    booking.paymentStatus = "Proof_Submitted";
    booking.paymentRejectionReason = "";
    booking.paymentRejectedAt = null;
    if (isResubmission) {
      booking.slipResubmissionCount =
        (Number(booking.slipResubmissionCount) || 0) + 1;
    }
    await booking.save();

    const adminChannels = await getAdminContactChannels();
    sendBookingEmail({
      to: adminChannels.adminEmail,
      subject: `${
        isResubmission ? "Resubmitted Bank Transfer Slip" : "Bank Transfer Proof Submitted"
      } — ${booking.bookingRef}`,
      heading: isResubmission
        ? "Guest Resubmitted Bank Transfer Slip"
        : "Guest Submitted Bank Transfer Proof",
      bookingRef: booking.bookingRef || String(booking._id),
      hotelName: booking.hotelId?.name || "StayLux Property",
      roomName: booking.roomName || booking.roomType,
      roomsCount: booking.roomsCount || 1,
      arrivalDate: new Date(booking.arrivalDate),
      departureDate: new Date(booking.departureDate),
      totalPrice: booking.finalAmount || booking.payment,
      statusLabel: `${
        isResubmission ? "Slip Resubmitted" : "Proof Submitted"
      } (Ref: ${booking.paymentReference || "Slip Uploaded"})`,
      extraNote: `Guest: ${booking.firstName} ${booking.lastName} (${booking.email}, ${booking.phone}). Review & confirm in StayLux Admin Panel.`,
    }).catch((err) =>
      logger.warn("Admin payment proof alert email skipped:", err?.message ?? err)
    );

    res.status(200).json({
      message: isResubmission
        ? "Updated bank transfer slip submitted! StayLux Admin will review and verify shortly."
        : "Payment proof submitted! StayLux Admin will verify your bank transfer and send your official confirmation shortly.",
      booking,
    });
  } catch (error) {
    next(error);
  }
};

export const rejectPaymentProofAdmin = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { id } = req.params;
    const reason = String(
      req.body?.reason ||
        "The uploaded bank slip or transfer reference could not be verified. Please upload the correct transfer receipt."
    )
      .trim()
      .slice(0, 400);

    const booking: any = await Booking.findById(id).populate({
      path: "hotelId",
      model: "Hotel",
      select: "name location",
    });
    if (!booking) {
      throw new NotFoundError("Booking not found");
    }
    if (["Canceled", "Expired", "No_Show"].includes(booking.status)) {
      throw new ValidationError("This reservation is already inactive.");
    }
    if (booking.paymentStatus === "Paid" || booking.adminConfirmed) {
      throw new ValidationError(
        "Cannot reject a bank slip after payment has already been confirmed."
      );
    }

    const platformSettings = await getCachedPlatformSettings();
    const holdHours = Math.max(1, Number(platformSettings.paymentHoldHours ?? 12));
    const now = new Date();
    const resubmissionDeadline = new Date(now.getTime() + holdHours * 3_600_000);

    booking.status = "Pending_Payment";
    booking.paymentStatus = "Resubmission_Required";
    booking.adminConfirmed = false;
    booking.adminConfirmedAt = null;
    booking.adminConfirmedBy = null;
    booking.paymentRejectionReason = reason;
    booking.paymentRejectedAt = now;
    booking.paymentExpiresAt = resubmissionDeadline;
    // Clear the invalid slip/reference so guest submits a clean replacement
    booking.paymentProofImage = "";
    booking.paymentReference = "";
    syncCommissionStatusForBooking(booking);
    await booking.save();

    const adminChannels = await getAdminContactChannels();
    const supportWaUrl = adminChannels.adminWhatsappDigits
      ? `https://wa.me/${adminChannels.adminWhatsappDigits}?text=${encodeURIComponent(
          `Hello StayLux Admin! I am resubmitting my bank transfer slip for booking ${booking.bookingRef}.`
        )}`
      : "";

    sendBookingEmail({
      to: booking.email,
      subject: `Action Required (${holdHours}h): Resubmit Bank Slip for ${booking.bookingRef}`,
      heading: `Bank Slip Rejected — Resubmit Within ${holdHours} Hours`,
      bookingRef: booking.bookingRef || String(booking._id),
      hotelName: booking.hotelId?.name || "StayLux Property",
      roomName: booking.roomName || booking.roomType,
      roomsCount: booking.roomsCount || 1,
      arrivalDate: new Date(booking.arrivalDate),
      departureDate: new Date(booking.departureDate),
      totalPrice: booking.finalAmount || booking.payment,
      statusLabel: `Resubmission Required (Deadline: ${resubmissionDeadline.toUTCString()})`,
      whatsappUrl: supportWaUrl,
      whatsappLabel: "Send Corrected Slip via StayLux Admin WhatsApp",
      extraNote: `Reason: ${reason} — Please upload your corrected bank slip in My Account → My Bookings (Option 1) or send it via StayLux Admin WhatsApp within ${holdHours} hours, otherwise your booking will be automatically canceled.`,
    }).catch((err) =>
      logger.warn("Guest slip rejection email skipped:", err?.message ?? err)
    );

    res.status(200).json({
      message: `Bank slip rejected. Guest has ${holdHours} hours to resubmit before automatic cancellation.`,
      booking,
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
    await syncBookingLifecycleStatuses({ hotelId: id });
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

    await syncBookingLifecycleStatuses({ hotelId: { $in: hotelIds } });

    const [bookings, adminChannels] = await Promise.all([
      Booking.find({
        hotelId: { $in: hotelIds },
        hiddenByPartner: { $ne: true },
      })
        .populate({ path: "hotelId", model: "Hotel", select: "name location image" })
        .sort({ createdAt: -1 }),
      getAdminContactChannels(),
    ]);

    // Strictly mask guest contact details & guest payment slips on the server
    // (Admin's partner payout proof slip IS included for the partner)
    res.status(200).json({
      bookings: bookings.map(sanitizeBookingForPartner),
      adminWhatsappDigits: adminChannels.adminWhatsappDigits,
      adminEmail: adminChannels.adminEmail,
    });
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

    await syncBookingLifecycleStatuses({ userId: id });

    const [bookings, settings, adminChannels] = await Promise.all([
      Booking.find({ userId: id, hiddenByGuest: { $ne: true } })
        .populate({
          path: "hotelId",
          model: "Hotel",
          select: "name location image policies",
        })
        .sort({ createdAt: -1 }),
      getCachedPlatformSettings(),
      getAdminContactChannels(),
    ]);

    res.status(200).json({
      bookings: bookings || [],
      bankDetails: settings.bankDetails,
      paymentHoldHours: settings.paymentHoldHours,
      freeCancellationDays: settings.freeCancellationDays,
      adminWhatsappDigits: adminChannels.adminWhatsappDigits,
    });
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
    const { bookingId, reason = "", refundBankDetails } = req.body;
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

    // Strict Admin-mediated rule: Only the Guest (within policy) or Admin can cancel.
    // Hotel partners manage room inventory only and cannot cancel guest reservations.
    if (booking.userId !== requesterId && !adminAllowed) {
      throw new ForbiddenError("You are not authorized to cancel this booking");
    }

    if (booking.status === "Canceled" || booking.status === "Expired") {
      throw new ValidationError("Booking is already canceled or expired");
    }
    if (!adminAllowed && ["Checked_In", "Completed"].includes(booking.status)) {
      throw new ValidationError(
        "Checked-in or completed reservations cannot be canceled."
      );
    }

    const settings = await getCachedPlatformSettings();
    const isPaidOrConfirmed =
      booking.paymentStatus === "Paid" ||
      booking.adminConfirmed === true ||
      ["Confirmed", "Checked_In", "Ongoing"].includes(booking.status);
    const hasVerifiedBankSlipPayment =
      (booking.paymentStatus === "Paid" || booking.adminConfirmed === true) &&
      Boolean(String(booking.paymentProofImage || "").trim()) &&
      parseMoney(booking.finalAmount ?? booking.payment) > 0;

    // Enforce 7-day pre-arrival cutoff for paid guest self-cancellations
    if (!adminAllowed && isPaidOrConfirmed) {
      const freeDays = Math.max(0, Number(settings.freeCancellationDays ?? 7));
      const nowMs = Date.now();
      const arrivalMs = new Date(booking.arrivalDate).getTime();
      const daysUntilArrival = (arrivalMs - nowMs) / 86_400_000;

      if (daysUntilArrival < freeDays) {
        throw new ValidationError(
          `Free cancellation is available up to ${freeDays} days before arrival. Bookings within ${freeDays} days of check-in are non-refundable — please contact StayLux Admin for emergency assistance.`
        );
      }

      // Only require refund bank details if the guest actually paid with a bank slip
      if (hasVerifiedBankSlipPayment) {
        const bankName = String(refundBankDetails?.bankName || "").trim();
        const accountName = String(refundBankDetails?.accountName || "").trim();
        const accountNumber = String(refundBankDetails?.accountNumber || "").trim();
        if (!bankName || !accountName || !accountNumber) {
          throw new ValidationError(
            "Please provide your Bank Name, Account Holder Name, and Account Number so StayLux Admin can process your bank refund."
          );
        }

        booking.refundBankDetails = {
          bankName: bankName.slice(0, 120),
          branchName: String(refundBankDetails?.branchName || "").trim().slice(0, 120),
          accountName: accountName.slice(0, 120),
          accountNumber: accountNumber.slice(0, 64),
        };
      }
    }

    booking.status = "Canceled";
    booking.adminConfirmed = false;
    booking.payoutStatus = "Voided";
    booking.canceledBy = adminAllowed ? "admin" : "guest";
    booking.cancellationReason = String(reason || "").slice(0, 500);

    if (hasVerifiedBankSlipPayment && booking.refundStatus !== "Refunded") {
      booking.refundStatus = "Refund_Pending";
      booking.refundAmount = parseMoney(booking.finalAmount ?? booking.payment);
      booking.refundRequestedAt = new Date();
      booking.refundReason = String(reason || "").trim().slice(0, 500);
    } else if (!hasVerifiedBankSlipPayment) {
      // Clear stale payment hold / resubmission state on unpaid cancellations
      booking.paymentStatus = "Expired";
      booking.paymentRejectionReason = "";
      booking.paymentRejectedAt = null;
      booking.refundStatus = "None";
      booking.refundAmount = 0;
    }

    // Release promo redemption count if an unpaid hold is canceled before payment
    if (!isPaidOrConfirmed && booking.promoCode) {
      Offer.updateOne(
        { code: booking.promoCode, usedCount: { $gt: 0 } },
        { $inc: { usedCount: -1 } }
      ).catch(() => {});
    }

    syncCommissionStatusForBooking(booking);
    await booking.save();

    const hotelObj: any = booking.hotelId;
    const adminChannels = await getAdminContactChannels();

    // 1. Email Guest confirming cancellation (+ refund status if paid)
    sendBookingEmail({
      to: booking.email,
      subject: `StayLux Booking Canceled (${booking.bookingRef || booking._id})`,
      heading:
        booking.refundStatus === "Refund_Pending"
          ? "Reservation Canceled — Bank Refund Queued"
          : "Reservation Canceled",
      bookingRef: booking.bookingRef || String(booking._id),
      hotelName: hotelObj?.name || "StayLux Property",
      roomName: booking.roomName || booking.roomType,
      roomsCount: booking.roomsCount || 1,
      arrivalDate: new Date(booking.arrivalDate),
      departureDate: new Date(booking.departureDate),
      totalPrice: booking.finalAmount || booking.payment,
      statusLabel:
        booking.refundStatus === "Refund_Pending"
          ? "Canceled — Full Bank Refund Pending Admin Processing"
          : `Canceled (by ${booking.canceledBy})`,
      extraNote:
        booking.refundStatus === "Refund_Pending"
          ? `Your full refund of $${booking.refundAmount} USD will be transferred to your provided bank account within 3–5 business days.`
          : booking.cancellationReason
          ? `Reason: ${booking.cancellationReason}`
          : undefined,
    }).catch((err) =>
      logger.warn("Guest cancellation email skipped:", err?.message ?? err)
    );

    // 2. Automatically inform the Hotel Partner (zero guest contact info leaked!)
    if (hotelObj?.contactEmail) {
      sendBookingEmail({
        to: hotelObj.contactEmail,
        subject: `StayLux Booking Canceled (${booking.bookingRef}) — Rooms Released`,
        heading: "Guest Reservation Canceled — Inventory Released",
        bookingRef: booking.bookingRef || String(booking._id),
        hotelName: hotelObj.name || "StayLux Property",
        roomName: booking.roomName || booking.roomType,
        roomsCount: booking.roomsCount || 1,
        arrivalDate: new Date(booking.arrivalDate),
        departureDate: new Date(booking.departureDate),
        totalPrice: booking.hotelNetAmount || 0,
        priceLabel: "Voided Hotel Net Payout",
        statusLabel: "Canceled — Rooms Automatically Restored to Live Availability",
        extraNote: `Guest: ${booking.firstName} ${booking.lastName}. Your ${booking.roomsCount || 1} room(s) have been automatically released back into StayLux availability.${
          booking.cancellationReason ? ` Reason: ${booking.cancellationReason}` : ""
        }`,
      }).catch((err) =>
        logger.warn("Hotel partner cancellation email skipped:", err?.message ?? err)
      );
    }

    // 3. If paid refund is pending, alert StayLux Admin immediately
    if (booking.refundStatus === "Refund_Pending") {
      sendBookingEmail({
        to: adminChannels.adminEmail,
        subject: `Refund Required (${booking.bookingRef}) — $${booking.refundAmount} USD`,
        heading: "Action Required: Guest Bank Refund Requested",
        bookingRef: booking.bookingRef || String(booking._id),
        hotelName: hotelObj?.name || "StayLux Property",
        roomName: booking.roomName || booking.roomType,
        roomsCount: booking.roomsCount || 1,
        arrivalDate: new Date(booking.arrivalDate),
        departureDate: new Date(booking.departureDate),
        totalPrice: booking.refundAmount,
        priceLabel: "Refund Payable",
        statusLabel: "Refund Pending",
        extraNote: `Guest ${booking.firstName} ${booking.lastName} canceled within the ${settings.freeCancellationDays}-day free window. Review refund bank details & mark refunded in StayLux Admin Panel.`,
      }).catch(() => {});
    }

    res.status(200).json({
      message:
        booking.refundStatus === "Refund_Pending"
          ? "Booking canceled, rooms released, hotel notified, and your bank refund request has been sent to StayLux Admin."
          : "Booking canceled and held rooms released immediately.",
      booking,
    });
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
    await syncBookingLifecycleStatuses({});
    const [bookings, partnerProfiles] = await Promise.all([
      Booking.find()
        .populate({ path: "hotelId", model: "Hotel" })
        .sort({ createdAt: -1 }),
      PartnerProfile.find({}, { userId: 1, payoutBankDetails: 1, contactEmail: 1 }).lean(),
    ]);

    const profileByOwner = new Map<string, any>(
      (partnerProfiles as any[]).map((p) => [p.userId, p])
    );

    const enriched = bookings.map((b: any) => {
      const obj = b.toObject();
      const hotel = obj.hotelId;
      const ownerProfile = hotel?.ownerId ? profileByOwner.get(hotel.ownerId) : null;
      const resolvedBank = hotel?.payoutBankDetails?.accountNumber
        ? hotel.payoutBankDetails
        : ownerProfile?.payoutBankDetails || {};
      return {
        ...obj,
        partnerPayoutBankDetails: resolvedBank,
      };
    });

    res.status(200).json({ bookings: enriched });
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
    const {
      status,
      paymentStatus,
      adminConfirmed,
      paymentProofImage,
      paymentReference,
      paymentProofSource,
    } = req.body;

    const booking: any = await Booking.findById(id).populate({
      path: "hotelId",
      model: "Hotel",
    });
    if (!booking) {
      throw new NotFoundError("Booking not found");
    }

    // Hard lock: Once a guest cancels their reservation, Admin cannot edit its Booking Status or Payment Status.
    // (Admin may still process eligible refunds via PATCH /api/bookings/:id/refund or delete the record.)
    if (booking.status === "Canceled" && booking.canceledBy === "guest") {
      throw new ValidationError(
        "This reservation was canceled by the guest. Booking status is locked and cannot be edited."
      );
    }

    // Allow Admin to manually attach a guest's WhatsApp bank transfer slip & reference
    if (paymentProofImage !== undefined && String(paymentProofImage).trim()) {
      const cleanedProof = String(paymentProofImage).trim();
      if (
        !/^(?:https?:\/\/|data:image\/(?:png|jpe?g|webp|gif|avif);base64,)/i.test(
          cleanedProof
        )
      ) {
        throw new ValidationError("Invalid bank transfer slip image format");
      }
      booking.paymentProofImage = cleanedProof;
      booking.paymentProofSubmittedAt = new Date();
      booking.paymentProofSource =
        paymentProofSource === "website" ? "website" : "admin_whatsapp";
      booking.paymentRejectionReason = "";
      booking.paymentRejectedAt = null;
    }
    if (paymentReference !== undefined && String(paymentReference).trim()) {
      booking.paymentReference = String(paymentReference).trim().slice(0, 120);
    }

    const wasConfirmed =
      booking.adminConfirmed === true || booking.status === "Confirmed";
    const wasCanceled = ["Canceled", "No_Show", "Expired"].includes(booking.status);

    if (status) {
      if (!(VALID_BOOKING_STATUSES as readonly string[]).includes(status)) {
        throw new ValidationError("Invalid booking status");
      }
      booking.status = status;
      if (status === "Confirmed" && !booking.confirmedAt) {
        booking.confirmedAt = new Date();
      }
      if (status === "Canceled") {
        booking.canceledBy = "admin";
      }
    }

    if (paymentStatus) {
      if (!(VALID_PAYMENT_STATUSES as readonly string[]).includes(paymentStatus)) {
        throw new ValidationError("Invalid payment status");
      }
      booking.paymentStatus = paymentStatus;
    }

    const adminUserId = (req as any)?.auth?.userId || null;
    const effectiveStatus = status || booking.status;
    const isInactiveTarget = ["Canceled", "No_Show", "Expired"].includes(
      effectiveStatus
    );
    const isNowConfirming =
      !isInactiveTarget &&
      (adminConfirmed === true ||
        status === "Confirmed" ||
        (paymentStatus === "Paid" && !wasConfirmed));

    // If Admin explicitly restores a previously canceled/expired booking into an active status, verify room availability first
    if (wasCanceled && !isInactiveTarget && booking.hotelId) {
      const normalizedHotel = normalizeHotelDoc(booking.hotelId, {
        includePrivateContact: true,
      });
      const matchedRoom = findMatchingRoomType(
        normalizedHotel.roomTypes || [],
        booking.roomKey || booking.roomType
      );
      if (matchedRoom) {
        await assertRoomAvailability({
          hotelId: String(normalizedHotel._id),
          roomTypes: normalizedHotel.roomTypes || [],
          matchedRoom,
          arrival: new Date(booking.arrivalDate),
          departure: new Date(booking.departureDate),
          roomsCount: Math.max(1, Number(booking.roomsCount) || 1),
        });
      }
    }

    if (isNowConfirming) {
      if (!booking.paymentProofImage) {
        throw new ValidationError(
          "A guest bank transfer slip image is required before confirming payment. If the guest sent their slip via WhatsApp, upload that bank slip image while confirming."
        );
      }
      booking.status =
        status && ["Checked_In", "Completed", "Ongoing"].includes(status)
          ? status
          : "Confirmed";
      booking.paymentStatus = "Paid";
      booking.adminConfirmed = true;
      booking.adminConfirmedAt = booking.adminConfirmedAt || new Date();
      booking.adminConfirmedBy = adminUserId;
      booking.confirmedAt = booking.confirmedAt || new Date();
      booking.paymentRejectionReason = "";
      booking.paymentRejectedAt = null;

      const settings = await getCachedPlatformSettings();
      const confirmedFinalAmt = parseMoney(booking.finalAmount ?? booking.payment);
      const confirmedNetAmt = parseMoney(booking.hotelNetAmount);

      if (confirmedFinalAmt <= 0 || confirmedNetAmt <= 0) {
        // Never schedule or mark a $0 booking as Payable or Overdue
        booking.payoutStatus = "Voided";
        booking.payoutDueDate = null;
      } else if (
        !booking.payoutReleaseDate ||
        booking.payoutStatus === "Pending_Payment" ||
        booking.payoutStatus === "Voided"
      ) {
        const schedule = computePayoutSchedule(
          new Date(booking.arrivalDate),
          settings,
          booking.adminConfirmedAt || new Date()
        );
        booking.payoutReleaseDate = schedule.payoutReleaseDate;
        booking.payoutDueDate = schedule.payoutDueDate;
        if (booking.payoutStatus !== "Paid_To_Hotel") {
          booking.payoutStatus = schedule.initialPayoutStatus;
        }
      }
    } else if (
      adminConfirmed === false ||
      status === "Pending_Payment" ||
      paymentStatus === "Awaiting_Bank_Transfer" ||
      paymentStatus === "Resubmission_Required" ||
      isInactiveTarget
    ) {
      booking.adminConfirmed = false;
      booking.adminConfirmedAt = null;
      booking.adminConfirmedBy = null;
      if (paymentStatus === "Resubmission_Required") {
        const settings = await getCachedPlatformSettings();
        const holdHours = Math.max(1, Number(settings.paymentHoldHours ?? 12));
        booking.status = "Pending_Payment";
        booking.paymentExpiresAt = new Date(Date.now() + holdHours * 3_600_000);
        booking.paymentRejectedAt = new Date();
        if (!booking.paymentRejectionReason) {
          booking.paymentRejectionReason =
            "Please upload a clear, valid bank transfer slip matching the exact booking amount within 12 hours.";
        }
      }
      if (booking.payoutStatus !== "Paid_To_Hotel") {
        booking.payoutStatus = isInactiveTarget ? "Voided" : "Pending_Payment";
      }
      if (
        status === "Canceled" &&
        wasConfirmed &&
        Boolean(String(booking.paymentProofImage || "").trim()) &&
        parseMoney(booking.finalAmount ?? booking.payment) > 0 &&
        booking.refundStatus === "None"
      ) {
        booking.refundStatus = "Refund_Pending";
        booking.refundAmount = parseMoney(booking.finalAmount ?? booking.payment);
        booking.refundRequestedAt = booking.refundRequestedAt || new Date();
      } else if (
        status === "Canceled" &&
        !wasConfirmed &&
        ["Awaiting_Bank_Transfer", "Proof_Submitted", "Resubmission_Required"].includes(
          booking.paymentStatus
        )
      ) {
        booking.paymentStatus = "Expired";
        booking.paymentRejectionReason = "";
        booking.paymentRejectedAt = null;
      }
    }

    syncCommissionStatusForBooking(booking);
    await booking.save();

    const hotelObj: any = booking.hotelId;
    const guestConfirmationWhatsappUrl = buildAdminGuestConfirmationWhatsAppLink({
      guestPhone: booking.phone,
      bookingRef: booking.bookingRef || String(booking._id),
      hotelName: hotelObj?.name || "StayLux Property",
      hotelLocation: hotelObj?.location || "",
      roomName: booking.roomName || booking.roomType,
      roomsCount: booking.roomsCount || 1,
      firstName: booking.firstName || "Guest",
      arrivalDate: new Date(booking.arrivalDate),
      departureDate: new Date(booking.departureDate),
      totalPrice: Number(booking.finalAmount || booking.payment || 0),
    });

    // Trigger official confirmation email ONLY after manual Admin confirmation
    if (isNowConfirming && !wasConfirmed) {
      const adminChannels = await getAdminContactChannels();
      const supportWaUrl = adminChannels.adminWhatsappDigits
        ? `https://wa.me/${adminChannels.adminWhatsappDigits}?text=${encodeURIComponent(
            `Hello StayLux Support! Question regarding my confirmed booking ${booking.bookingRef}.`
          )}`
        : "";

      sendBookingEmail({
        to: booking.email,
        subject: `Confirmed! StayLux Booking Voucher (${booking.bookingRef}) — ${
          hotelObj?.name || "Your Stay"
        }`,
        heading: "Payment Verified & Booking Confirmed!",
        bookingRef: booking.bookingRef || String(booking._id),
        hotelName: hotelObj?.name || "StayLux Property",
        roomName: booking.roomName || booking.roomType,
        roomsCount: booking.roomsCount || 1,
        arrivalDate: new Date(booking.arrivalDate),
        departureDate: new Date(booking.departureDate),
        totalPrice: booking.finalAmount || booking.payment,
        statusLabel: "Confirmed & Paid (Bank Transfer Verified by StayLux Admin)",
        whatsappUrl: supportWaUrl,
        whatsappLabel: "Message StayLux Concierge on WhatsApp",
        extraNote:
          "Your StayLux loyalty points have been credited! You may print your official reservation voucher anytime from My Account -> My Bookings.",
      }).catch((err) =>
        logger.warn("Guest confirmed email skipped:", err?.message ?? err)
      );

      // Notify Hotel Partner with Net Payout (strictly zero guest contact details!)
      if (hotelObj?.contactEmail) {
        sendBookingEmail({
          to: hotelObj.contactEmail,
          subject: `Confirmed StayLux Booking (${booking.bookingRef}) — Net Payout $${booking.hotelNetAmount}`,
          heading: "New Confirmed Reservation (Payment Verified by StayLux)",
          bookingRef: booking.bookingRef || String(booking._id),
          hotelName: hotelObj.name || "StayLux Property",
          roomName: booking.roomName || booking.roomType,
          roomsCount: booking.roomsCount || 1,
          arrivalDate: new Date(booking.arrivalDate),
          departureDate: new Date(booking.departureDate),
          totalPrice: booking.hotelNetAmount || 0,
          priceLabel: "Your Net Payout (After Website Commission)",
          statusLabel: `Confirmed for ${booking.firstName} ${booking.lastName} (${booking.adults} Adults, ${booking.children} Children)`,
          extraNote: `Gross: $${booking.finalAmount} USD • Website Commission (${booking.commissionRate}%): -$${booking.commissionAmount} USD • Your Net Payout: $${booking.hotelNetAmount} USD. Scheduled Payout Due Date: ${
            booking.payoutDueDate
              ? new Date(booking.payoutDueDate).toDateString()
              : "Per StayLux schedule"
          }.`,
        }).catch((err) =>
          logger.warn("Hotel partner confirmed alert email skipped:", err?.message ?? err)
        );
      }
    }

    // Inform Hotel Partner automatically if Admin cancels a previously active booking
    if (
      ["Canceled", "No_Show"].includes(booking.status) &&
      !wasCanceled &&
      hotelObj?.contactEmail
    ) {
      sendBookingEmail({
        to: hotelObj.contactEmail,
        subject: `Booking Canceled (${booking.bookingRef}) — Rooms Restored`,
        heading: "Reservation Canceled by StayLux Admin",
        bookingRef: booking.bookingRef || String(booking._id),
        hotelName: hotelObj.name || "StayLux Property",
        roomName: booking.roomName || booking.roomType,
        roomsCount: booking.roomsCount || 1,
        arrivalDate: new Date(booking.arrivalDate),
        departureDate: new Date(booking.departureDate),
        totalPrice: booking.hotelNetAmount || 0,
        priceLabel: "Voided Hotel Net Payout",
        statusLabel: `${booking.status} — Rooms Automatically Restored`,
        extraNote: `Guest: ${booking.firstName} ${booking.lastName}. The reserved rooms are now back in your live StayLux availability.`,
      }).catch(() => {});
    }

    res.status(200).json({
      message: isNowConfirming
        ? "Payment verified, booking confirmed, and official confirmation email sent!"
        : "Booking updated",
      booking,
      guestConfirmationWhatsappUrl,
    });
  } catch (error) {
    next(error);
  }
};

export const requestBookingRefund = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { id } = req.params;
    const { refundBankDetails, reason = "" } = req.body || {};
    const requesterId = (req as any)?.auth?.userId;

    const booking: any = await Booking.findById(id).populate({
      path: "hotelId",
      model: "Hotel",
    });
    if (!booking) {
      throw new NotFoundError("Booking not found");
    }
    if (booking.userId !== requesterId) {
      throw new ForbiddenError("You can only request a refund for your own booking");
    }
    if (booking.refundStatus === "Refund_Pending") {
      throw new ValidationError(
        "A bank refund request is already pending for this booking."
      );
    }
    if (booking.refundStatus === "Refunded") {
      throw new ValidationError("This booking has already been refunded.");
    }
    if (["Checked_In", "Completed", "No_Show", "Expired"].includes(booking.status)) {
      throw new ValidationError(
        "Refunds cannot be requested for checked-in, completed, expired, or no-show bookings."
      );
    }

    const paidAmount = parseMoney(booking.finalAmount ?? booking.payment);
    const hasVerifiedBankSlipPayment =
      (booking.paymentStatus === "Paid" || booking.adminConfirmed === true) &&
      Boolean(String(booking.paymentProofImage || "").trim()) &&
      paidAmount > 0;

    if (!hasVerifiedBankSlipPayment) {
      throw new ValidationError(
        "Refunds can only be requested after your payment has been verified with a bank transfer slip."
      );
    }

    const bankName = String(refundBankDetails?.bankName || "").trim();
    const accountName = String(refundBankDetails?.accountName || "").trim();
    const accountNumber = String(refundBankDetails?.accountNumber || "").trim();
    if (!bankName || !accountName || !accountNumber) {
      throw new ValidationError(
        "Please provide your Bank Name, Account Holder Name, and Account Number so StayLux Admin can transfer your refund."
      );
    }

    const settings = await getCachedPlatformSettings();
    const freeDays = Math.max(0, Number(settings.freeCancellationDays ?? 7));
    const wasAlreadyCanceled = booking.status === "Canceled";

    // If booking is still active (Confirmed / Ongoing), enforce the 7-day pre-arrival cutoff & cancel it
    if (!wasAlreadyCanceled) {
      const arrivalMs = new Date(booking.arrivalDate).getTime();
      const daysUntilArrival = (arrivalMs - Date.now()) / 86_400_000;
      if (daysUntilArrival < freeDays) {
        throw new ValidationError(
          `Refunds can only be requested at least ${freeDays} days before check-in. Bookings within ${freeDays} days of arrival are non-refundable.`
        );
      }
      booking.status = "Canceled";
      booking.canceledBy = "guest";
      booking.adminConfirmed = false;
      booking.cancellationReason =
        String(reason || "").trim().slice(0, 500) ||
        "Canceled by guest with refund request";
    }

    const cleanReason = String(reason || "").trim().slice(0, 500);
    booking.payoutStatus = "Voided";
    booking.refundStatus = "Refund_Pending";
    booking.refundAmount = paidAmount;
    booking.refundRequestedAt = new Date();
    booking.refundReason = cleanReason;
    booking.refundBankDetails = {
      bankName: bankName.slice(0, 120),
      branchName: String(refundBankDetails?.branchName || "").trim().slice(0, 120),
      accountName: accountName.slice(0, 120),
      accountNumber: accountNumber.slice(0, 64),
    };

    syncCommissionStatusForBooking(booking);
    await booking.save();

    const hotelObj: any = booking.hotelId;
    const adminChannels = await getAdminContactChannels();

    // 1. Email Guest confirming refund request queued
    sendBookingEmail({
      to: booking.email,
      subject: `Refund Request Received (${booking.bookingRef || booking._id})`,
      heading: "Your Bank Refund Request Has Been Submitted",
      bookingRef: booking.bookingRef || String(booking._id),
      hotelName: hotelObj?.name || "StayLux Property",
      roomName: booking.roomName || booking.roomType,
      roomsCount: booking.roomsCount || 1,
      arrivalDate: new Date(booking.arrivalDate),
      departureDate: new Date(booking.departureDate),
      totalPrice: booking.refundAmount,
      priceLabel: "Requested Refund Amount",
      statusLabel: "Canceled — Bank Refund Pending Admin Processing",
      extraNote: `Your refund of $${booking.refundAmount} USD to ${booking.refundBankDetails.bankName} (${booking.refundBankDetails.accountNumber}) has been queued for StayLux Admin review (3–5 business days).`,
    }).catch((err) =>
      logger.warn("Guest refund request email skipped:", err?.message ?? err)
    );

    // 2. If rooms were just released, notify Hotel Partner
    if (!wasAlreadyCanceled && hotelObj?.contactEmail) {
      sendBookingEmail({
        to: hotelObj.contactEmail,
        subject: `StayLux Booking Canceled (${booking.bookingRef}) — Rooms Released`,
        heading: "Guest Reservation Canceled — Inventory Released",
        bookingRef: booking.bookingRef || String(booking._id),
        hotelName: hotelObj.name || "StayLux Property",
        roomName: booking.roomName || booking.roomType,
        roomsCount: booking.roomsCount || 1,
        arrivalDate: new Date(booking.arrivalDate),
        departureDate: new Date(booking.departureDate),
        totalPrice: booking.hotelNetAmount || 0,
        priceLabel: "Voided Hotel Net Payout",
        statusLabel: "Canceled — Rooms Automatically Restored to Live Availability",
        extraNote: `Guest: ${booking.firstName} ${booking.lastName}. Your ${booking.roomsCount || 1} room(s) have been automatically released back into StayLux availability.`,
      }).catch(() => {});
    }

    // 3. Alert StayLux Admin immediately
    sendBookingEmail({
      to: adminChannels.adminEmail,
      subject: `Bank Refund Requested (${booking.bookingRef}) — $${booking.refundAmount} USD`,
      heading: "Action Required: Guest Bank Refund Requested",
      bookingRef: booking.bookingRef || String(booking._id),
      hotelName: hotelObj?.name || "StayLux Property",
      roomName: booking.roomName || booking.roomType,
      roomsCount: booking.roomsCount || 1,
      arrivalDate: new Date(booking.arrivalDate),
      departureDate: new Date(booking.departureDate),
      totalPrice: booking.refundAmount,
      priceLabel: "Refund Payable",
      statusLabel: "Refund Pending",
      extraNote: `Guest ${booking.firstName} ${booking.lastName} requested a bank refund to ${booking.refundBankDetails.bankName} (${booking.refundBankDetails.accountName} / ${booking.refundBankDetails.accountNumber}).${
        cleanReason ? ` Reason: ${cleanReason}` : ""
      } Review & mark refunded in StayLux Admin Panel.`,
    }).catch(() => {});

    res.status(200).json({
      message:
        "Refund request submitted! StayLux Admin has received your bank details and will process your transfer within 3–5 business days.",
      booking,
    });
  } catch (error) {
    next(error);
  }
};

export const markBookingRefundedAdmin = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { id } = req.params;
    const refundReference = String(
      req.body?.refundReference || `REF-${Date.now()}`
    ).trim().slice(0, 120);
    const refundProofImage = String(req.body?.refundProofImage || "").trim();

    if (
      refundProofImage &&
      !/^(?:https?:\/\/|data:image\/(?:png|jpe?g|webp|gif|avif);base64,)/i.test(
        refundProofImage
      )
    ) {
      throw new ValidationError("Invalid refund proof slip image format");
    }

    const booking: any = await Booking.findById(id).populate({
      path: "hotelId",
      model: "Hotel",
      select: "name location",
    });
    if (!booking) {
      throw new NotFoundError("Booking not found");
    }

    const refundableAmt = parseMoney(
      booking.refundAmount || booking.finalAmount || booking.payment
    );
    if (!String(booking.paymentProofImage || "").trim() || refundableAmt <= 0) {
      throw new ValidationError(
        "Refunds can only be processed for reservations paid with a verified bank transfer slip."
      );
    }

    booking.refundStatus = "Refunded";
    booking.paymentStatus = "Refunded";
    booking.refundReference = refundReference;
    if (refundProofImage) {
      booking.refundProofImage = refundProofImage;
    }
    booking.refundedAt = new Date();
    booking.adminConfirmed = false;
    booking.payoutStatus = "Voided";
    if (!booking.refundAmount) {
      booking.refundAmount = refundableAmt;
    }
    await booking.save();

    sendBookingEmail({
      to: booking.email,
      subject: `Bank Refund Completed (${booking.bookingRef}) — $${booking.refundAmount} USD`,
      heading: "Your StayLux Bank Refund Has Been Sent",
      bookingRef: booking.bookingRef || String(booking._id),
      hotelName: booking.hotelId?.name || "StayLux Property",
      roomName: booking.roomName || booking.roomType,
      roomsCount: booking.roomsCount || 1,
      arrivalDate: new Date(booking.arrivalDate),
      departureDate: new Date(booking.departureDate),
      totalPrice: booking.refundAmount,
      priceLabel: "Refunded Amount",
      statusLabel: `Refunded (Transfer Ref: ${refundReference})`,
      extraNote: refundProofImage
        ? "The bank refund has been transferred to your provided bank account, and the transfer proof slip is now available in My Bookings. Please allow 1–2 business days for your bank to post the funds."
        : "The bank refund has been transferred to your provided bank account. Please allow 1–2 business days for your bank to post the funds.",
    }).catch((err) =>
      logger.warn("Guest refund email skipped:", err?.message ?? err)
    );

    res.status(200).json({
      message: `Refund marked complete (Ref: ${refundReference}) and guest notified`,
      booking,
    });
  } catch (error) {
    next(error);
  }
};

export const deleteOldBookingUser = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { id } = req.params;
    const userId = (req as any)?.auth?.userId;

    const booking: any = await Booking.findById(id);
    if (!booking) {
      throw new NotFoundError("Booking not found");
    }
    if (booking.userId !== userId) {
      throw new ForbiddenError("You can only delete your own old bookings");
    }

    const isOldStatus = ["Completed", "Canceled", "Expired", "No_Show"].includes(
      booking.status
    );
    if (!isOldStatus) {
      throw new ValidationError(
        "Active or upcoming bookings cannot be deleted. Please cancel eligible bookings first."
      );
    }
    if (booking.refundStatus === "Refund_Pending") {
      throw new ValidationError(
        "This booking has a bank refund in progress and can be deleted once the refund is completed."
      );
    }

    booking.hiddenByGuest = true;
    await booking.save();

    res.status(200).json({
      message: `Removed old booking ${booking.bookingRef || id} from your history.`,
      bookingId: String(booking._id),
    });
  } catch (error) {
    next(error);
  }
};

export const deleteOldBookingPartner = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { id } = req.params;
    const userId = (req as any)?.auth?.userId;

    const booking: any = await Booking.findById(id).populate({
      path: "hotelId",
      model: "Hotel",
      select: "ownerId name",
    });
    if (!booking) {
      throw new NotFoundError("Booking not found");
    }
    if (!booking.hotelId || booking.hotelId.ownerId !== userId) {
      throw new ForbiddenError(
        "You can only remove old records belonging to your own properties."
      );
    }

    const isOldStatus = ["Completed", "Canceled", "Expired", "No_Show"].includes(
      booking.status
    );
    if (!isOldStatus) {
      throw new ValidationError(
        "Active or upcoming reservations cannot be removed."
      );
    }

    if (
      ["Escrow_Held", "Payable", "Overdue"].includes(booking.payoutStatus)
    ) {
      throw new ValidationError(
        "This booking still has an unsettled net payout and cannot be removed until settled."
      );
    }

    booking.hiddenByPartner = true;
    await booking.save();

    res.status(200).json({
      message: `Removed old booking ${booking.bookingRef || id} from your Partner Portal.`,
      bookingId: String(booking._id),
    });
  } catch (error) {
    next(error);
  }
};

export const deleteBookingAdmin = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { id } = req.params;
    const deleted = await Booking.findByIdAndDelete(id);
    if (!deleted) {
      throw new NotFoundError("Reservation not found");
    }

    if (
      deleted.promoCode &&
      !deleted.adminConfirmed &&
      deleted.paymentStatus !== "Paid"
    ) {
      Offer.updateOne(
        { code: deleted.promoCode, usedCount: { $gt: 0 } },
        { $inc: { usedCount: -1 } }
      ).catch(() => {});
    }

    res.status(200).json({
      message: `Reservation ${deleted.bookingRef || id} permanently deleted`,
      bookingId: String(deleted._id),
    });
  } catch (error) {
    next(error);
  }
};
