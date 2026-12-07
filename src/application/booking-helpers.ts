import Booking from "../infrastructure/schemas/Booking";
import Offer from "../infrastructure/schemas/Offer";
import { escapeHtml, getMailTransporter } from "./contact";
import { ensureDefaultOffers } from "./offer";

export const FALLBACK_WHATSAPP_NUMBER = (
  process.env.WHATSAPP_STORE_NUMBER || ""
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

export function generateBookingRef(): string {
  const now = new Date();
  const ym = `${String(now.getFullYear()).slice(-2)}${String(
    now.getMonth() + 1
  ).padStart(2, "0")}`;
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `SLX-${ym}-${rand}`;
}

export function buildWhatsAppOrderLink(params: {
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

  if (destNumber.length < 7) {
    return "";
  }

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

export async function sendBookingEmail(opts: {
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

export function syncCommissionStatusForBooking(booking: any) {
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

export async function syncCompletedStatuses(filter: Record<string, any>) {
  const now = new Date();
  await Booking.updateMany(
    {
      ...filter,
      status: { $in: ["Ongoing", "Confirmed", "Checked_In"] },
      departureDate: { $lt: now },
    },
    { $set: { status: "Completed" } }
  );
  await Booking.updateMany(
    {
      ...filter,
      status: "Completed",
      commissionStatus: "Pending",
    },
    { $set: { commissionStatus: "Due" } }
  );
}
