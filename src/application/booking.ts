import { Request, Response, NextFunction } from "express";
import Booking from "../infrastructure/schemas/Booking";
import Hotel, {
  buildDefaultRoomTypes,
  normalizeHotelDoc,
} from "../infrastructure/schemas/Hotel";
import { getPlatformSettings } from "../infrastructure/schemas/PlatformSettings";
import { CreateBookingDTO } from "../domain/dtos/booking";
import ValidationError from "../domain/errors/validation-error";
import NotFoundError from "../domain/errors/not-found-error";
import ForbiddenError from "../domain/errors/forbidden-error";
import { checkIsAdminRequest } from "../api/middlewares/authorization-middleware";
import { escapeHtml, getMailTransporter } from "./contact";
import Offer from "../infrastructure/schemas/Offer";
import { ensureDefaultOffers } from "./offer";
import { assertRoomAvailability, findMatchingRoomType } from "./availability";

const FALLBACK_WHATSAPP_NUMBER = (
  process.env.WHATSAPP_STORE_NUMBER || "94771231234"
).replace(/[^0-9]/g, "");

export const VALID_BOOKING_STATUSES = [
  "Pending_Confirmation",
  "Confirmed",
  "Checked_In",
  "Ongoing",
  "Completed",
  "Canceled",
  "No_Show",
] as const;

export const VALID_PAYMENT_STATUSES = [
  "Pending_WhatsApp",
  "Pay_At_Hotel",
  "Paid",
  "Refunded",
] as const;

export async function evaluatePromoCode(
  codeRaw: string,
  subtotal: number,
  roomType: string,
  nights: number,
  hotelId?: string,
  roomKey?: string
): Promise<{
  valid: boolean;
  code: string;
  discountPercent: number;
  discountAmount: number;
  fundedBy: "none" | "platform" | "hotel";
  scope?: "platform" | "hotel";
  reason?: string;
}> {
  const code = (codeRaw || "").trim().toUpperCase();
  if (!code) {
    return {
      valid: false,
      code: "",
      discountPercent: 0,
      discountAmount: 0,
      fundedBy: "none",
    };
  }

  await ensureDefaultOffers();
  const offer: any = await Offer.findOne({ code });

  if (!offer || !offer.isActive) {
    return {
      valid: false,
      code,
      discountPercent: 0,
      discountAmount: 0,
      fundedBy: "none",
      reason: "Invalid or inactive promo code.",
    };
  }

  // Scope check: hotel-specific offers only apply to their owning hotel
  if (offer.scope === "hotel" && offer.hotelId) {
    if (!hotelId || String(offer.hotelId) !== String(hotelId)) {
      return {
        valid: false,
        code,
        discountPercent: 0,
        discountAmount: 0,
        fundedBy: "none",
        reason: `Promo code ${code} is valid only for its offering hotel.`,
      };
    }
  }

  if (offer.validUntil && new Date(offer.validUntil) < new Date()) {
    return {
      valid: false,
      code,
      discountPercent: 0,
      discountAmount: 0,
      fundedBy: "none",
      reason: `Promo code ${code} has expired.`,
    };
  }

  if (offer.maxUses && offer.maxUses > 0 && offer.usedCount >= offer.maxUses) {
    return {
      valid: false,
      code,
      discountPercent: 0,
      discountAmount: 0,
      fundedBy: "none",
      reason: `Promo code ${code} has reached its redemption limit.`,
    };
  }

  if (offer.minNights && nights < offer.minNights) {
    return {
      valid: false,
      code,
      discountPercent: 0,
      discountAmount: 0,
      fundedBy: "none",
      reason: `${code} requires a stay of at least ${offer.minNights} nights.`,
    };
  }

  if (offer.allowedRoomTypes && offer.allowedRoomTypes.length > 0) {
    const allowed = offer.allowedRoomTypes.map((r: string) => r.toLowerCase());
    const typeMatch = allowed.includes(String(roomType || "").toLowerCase());
    const keyMatch = roomKey
      ? allowed.includes(String(roomKey).toLowerCase())
      : false;
    if (!typeMatch && !keyMatch) {
      return {
        valid: false,
        code,
        discountPercent: 0,
        discountAmount: 0,
        fundedBy: "none",
        reason: `${code} applies only to: ${offer.allowedRoomTypes.join(", ")} rooms.`,
      };
    }
  }

  const discountPercent = Number(offer.discountPercent) || 0;
  const discountAmount =
    Math.round(((subtotal * discountPercent) / 100) * 100) / 100;
  const scope: "platform" | "hotel" =
    offer.scope === "hotel" ? "hotel" : "platform";
  const fundedBy: "platform" | "hotel" =
    offer.fundedBy === "hotel" || scope === "hotel" ? "hotel" : "platform";

  return {
    valid: true,
    code,
    discountPercent,
    discountAmount,
    fundedBy,
    scope,
  };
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

function generateBookingRef(): string {
  const now = new Date();
  const ym = `${String(now.getFullYear()).slice(-2)}${String(
    now.getMonth() + 1
  ).padStart(2, "0")}`;
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `SLX-${ym}-${rand}`;
}

function buildWhatsAppOrderLink(params: {
  targetWhatsappNumber: string;
  bookingRef: string;
  hotelName: string;
  hotelLocation: string;
  roomName: string;
  roomsCount: number;
  firstName: string;
  lastName: string;
  phone: string;
  arrivalDate: Date;
  departureDate: Date;
  nights: number;
  adults: number;
  children: number;
  totalPrice: number;
  discountAmount: number;
  promoCode?: string;
  specialRequests?: string;
}): string {
  const cleanDigits = (params.targetWhatsappNumber || "").replace(/[^0-9]/g, "");
  const destNumber =
    cleanDigits.length >= 7 ? cleanDigits : FALLBACK_WHATSAPP_NUMBER;

  const lines = [
    `🏨 *StayLux Direct Hotel Reservation*`,
    `🔖 *Booking Ref:* ${params.bookingRef}`,
    `📍 *Property:* ${params.hotelName} (${params.hotelLocation})`,
    `🛏️ *Room:* ${params.roomsCount} × ${params.roomName}`,
    `📅 *Check-in:* ${params.arrivalDate.toISOString().slice(0, 10)}`,
    `📅 *Check-out:* ${params.departureDate.toISOString().slice(0, 10)} (${params.nights} night${params.nights > 1 ? "s" : ""})`,
    `👥 *Guests:* ${params.adults} Adult(s), ${params.children} Child(ren)`,
    `👤 *Guest:* ${params.firstName} ${params.lastName} (${params.phone})`,
    params.discountAmount > 0
      ? `🎁 *Promo (${params.promoCode}):* -$${params.discountAmount}`
      : "",
    `💳 *Total Payable:* $${params.totalPrice} USD`,
    params.specialRequests
      ? `📝 *Special Requests:* ${params.specialRequests}`
      : "",
    ``,
    `Hello ${params.hotelName} Reservations Team! I reserved via StayLux — please confirm my booking and share check-in / payment instructions.`,
  ].filter(Boolean);

  return `https://wa.me/${destNumber}?text=${encodeURIComponent(
    lines.join("\n")
  )}`;
}

async function sendBookingEmail(opts: {
  to: string;
  subject: string;
  heading: string;
  bookingRef: string;
  hotelName: string;
  roomName: string;
  roomsCount?: number;
  arrivalDate: Date;
  departureDate: Date;
  totalPrice: string | number;
  whatsappUrl?: string;
  statusLabel: string;
  extraNote?: string;
}) {
  const transporter = getMailTransporter();
  if (!transporter || !opts.to) return;

  const fromAddr = process.env.EMAIL_FROM || process.env.EMAIL_USER;
  const qtyPrefix =
    opts.roomsCount && opts.roomsCount > 1 ? `${opts.roomsCount} × ` : "";
  const html = `
  <div style="font-family:system-ui,-apple-system,sans-serif;background:#f6f8fa;padding:24px;">
    <div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:14px;overflow:hidden;box-shadow:0 4px 14px rgba(0,0,0,0.06);">
      <div style="background:#000000;color:#ffffff;padding:20px 28px;">
        <h2 style="margin:0;color:#f7b436;">StayLux</h2>
        <p style="margin:4px 0 0;font-size:14px;color:#d1d5db;">${escapeHtml(opts.heading)}</p>
      </div>
      <div style="padding:24px 28px;color:#111827;line-height:1.6;">
        <p style="margin:0 0 12px;"><strong>Reference:</strong> ${escapeHtml(opts.bookingRef)}</p>
        <p style="margin:0 0 8px;"><strong>Hotel:</strong> ${escapeHtml(opts.hotelName)}</p>
        <p style="margin:0 0 8px;"><strong>Room:</strong> ${escapeHtml(qtyPrefix + opts.roomName)}</p>
        <p style="margin:0 0 8px;"><strong>Check-in:</strong> ${opts.arrivalDate.toDateString()}</p>
        <p style="margin:0 0 8px;"><strong>Check-out:</strong> ${opts.departureDate.toDateString()}</p>
        <p style="margin:0 0 8px;"><strong>Total:</strong> $${escapeHtml(String(opts.totalPrice))} USD</p>
        <p style="margin:0 0 12px;"><strong>Status:</strong> ${escapeHtml(opts.statusLabel)}</p>
        ${
          opts.extraNote
            ? `<p style="margin:0 0 16px;padding:10px 12px;background:#fef3c7;border-radius:8px;font-size:13px;">${escapeHtml(opts.extraNote)}</p>`
            : ""
        }
        ${
          opts.whatsappUrl
            ? `<a href="${opts.whatsappUrl}" style="display:inline-block;background:#16a34a;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600;">Chat Directly with ${escapeHtml(opts.hotelName)} on WhatsApp</a>`
            : ""
        }
      </div>
      <div style="background:#f9fafb;padding:12px 28px;font-size:12px;color:#6b7280;text-align:center;">
        © ${new Date().getFullYear()} StayLux Luxury Hospitality
      </div>
    </div>
  </div>`;

  await transporter.sendMail({
    from: `"StayLux Reservations" <${fromAddr}>`,
    to: opts.to,
    subject: opts.subject,
    html,
  });
}

function syncCommissionStatusForBooking(booking: any) {
  // Never overwrite an already-settled commission automatically
  if (booking.commissionStatus === "Paid") return;

  if (booking.status === "Canceled" || booking.status === "No_Show") {
    booking.commissionStatus = "Waived";
  } else if (
    ["Confirmed", "Checked_In", "Completed", "Ongoing"].includes(booking.status)
  ) {
    booking.commissionStatus = "Due";
  } else {
    booking.commissionStatus = "Pending";
  }
}

async function syncCompletedStatuses(filter: Record<string, any>) {
  const now = new Date();
  await Booking.updateMany(
    {
      ...filter,
      status: { $in: ["Ongoing", "Confirmed", "Checked_In"] },
      departureDate: { $lt: now },
    },
    { $set: { status: "Completed" } }
  );
  // Ensure completed bookings that aren't Paid or Waived have commissionStatus = Due
  await Booking.updateMany(
    {
      ...filter,
      status: "Completed",
      commissionStatus: "Pending",
    },
    { $set: { commissionStatus: "Due" } }
  );
}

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

    const roomTypes = hotel.roomTypes || buildDefaultRoomTypes(hotel.price);
    const requestedRoomIdentifier = (data.roomKey || data.roomType || "").toLowerCase();
    const matchedRoom = findMatchingRoomType(roomTypes, requestedRoomIdentifier);
    if (!matchedRoom) {
      throw new ValidationError("Selected room category does not exist on this hotel");
    }

    const roomsCount = Math.max(1, Number(data.roomsCount) || 1);

    // Server-side room capacity, multi-room count & manual block inventory check
    await assertRoomAvailability({
      hotelId: data.hotelId,
      roomTypes,
      matchedRoom,
      arrival,
      departure,
      roomsCount,
    });

    const normalizedRoomKey = matchedRoom.roomKey || matchedRoom.type;
    const subtotal =
      Math.round(
        nights * roomsCount * Number(matchedRoom.price || hotel.price) * 100
      ) / 100;

    const promoEval = await evaluatePromoCode(
      data.promoCode || "",
      subtotal,
      matchedRoom.type || normalizedRoomKey,
      nights,
      String(hotel._id),
      normalizedRoomKey
    );
    if (data.promoCode && !promoEval.valid) {
      throw new ValidationError(promoEval.reason || "Invalid promo code");
    }

    const finalPrice = Math.max(
      1,
      Math.round((subtotal - promoEval.discountAmount) * 100) / 100
    );

    // Immutable platform commission snapshot
    const platformSettings = await getPlatformSettings();
    const commissionRate =
      hotel.commissionRate !== null && hotel.commissionRate !== undefined
        ? Number(hotel.commissionRate)
        : Number(platformSettings.defaultCommissionRate ?? 10);
    const commissionAmount =
      Math.round(((finalPrice * commissionRate) / 100) * 100) / 100;
    const hotelNetAmount =
      Math.round(Math.max(0, finalPrice - commissionAmount) * 100) / 100;

    const bookingRef = generateBookingRef();
    const paymentMethod = data.paymentMethod || "whatsapp";
    const paymentStatus =
      paymentMethod === "pay_at_hotel" ? "Pay_At_Hotel" : "Pending_WhatsApp";
    const initialStatus =
      paymentMethod === "pay_at_hotel" ? "Confirmed" : "Pending_Confirmation";
    const initialCommissionStatus =
      initialStatus === "Confirmed" ? "Due" : "Pending";

    const hotelWhatsappClean = (hotel.whatsappNumber || "").replace(/[^0-9]/g, "");
    const whatsappTargetNumber =
      hotelWhatsappClean.length >= 7
        ? hotelWhatsappClean
        : FALLBACK_WHATSAPP_NUMBER;

    const whatsappOrderUrl = buildWhatsAppOrderLink({
      targetWhatsappNumber: whatsappTargetNumber,
      bookingRef,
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
      totalPrice: finalPrice,
      discountAmount: promoEval.discountAmount,
      promoCode: promoEval.valid ? promoEval.code : undefined,
      specialRequests: data.specialRequests,
    });

    const created = await Booking.create({
      bookingRef,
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
      promoCode: promoEval.valid ? promoEval.code : "",
      subtotalAmount: subtotal,
      discountAmount: promoEval.discountAmount,
      discountFundedBy: promoEval.valid ? promoEval.fundedBy : "none",
      finalAmount: finalPrice,
      commissionRate,
      commissionAmount,
      hotelNetAmount,
      commissionStatus: initialCommissionStatus,
      payment: String(finalPrice),
      paymentMethod,
      paymentStatus,
      whatsappTargetNumber,
      whatsappOrderUrl,
      status: initialStatus,
      confirmedAt: initialStatus === "Confirmed" ? new Date() : null,
    });

    if (promoEval.valid && promoEval.code) {
      Offer.updateOne(
        { code: promoEval.code },
        { $inc: { usedCount: 1 } }
      ).catch(() => {});
    }

    // Non-blocking confirmation email to Guest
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
      console.warn("Guest booking email skipped:", err?.message ?? err)
    );

    // Non-blocking alert email to the Hotel Partner's reservations email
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
        console.warn("Hotel partner alert email skipped:", err?.message ?? err)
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
      .populate({
        path: "hotelId",
        model: "Hotel",
      })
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
    booking.canceledBy = adminAllowed
      ? "admin"
      : isHotelOwner
      ? "hotel"
      : "guest";
    booking.cancellationReason = String(reason || "");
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
      console.warn("Cancellation email skipped:", err?.message ?? err)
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
      .populate({
        path: "hotelId",
        model: "Hotel",
      })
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
    const { status, paymentStatus, cancellationReason } = req.body;

    const booking: any = await Booking.findById(id);
    if (!booking) {
      throw new NotFoundError("Booking not found");
    }

    if (status && (VALID_BOOKING_STATUSES as readonly string[]).includes(status)) {
      booking.status = status;
      if (status === "Confirmed" && !booking.confirmedAt) {
        booking.confirmedAt = new Date();
      }
      if (status === "Canceled" || status === "No_Show") {
        booking.canceledBy = "admin";
        if (cancellationReason) {
          booking.cancellationReason = String(cancellationReason);
        }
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

    // Notify guest by email on confirmation or hotel-initiated cancellation (transparency + anti-evasion)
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
