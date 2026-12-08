import Booking from "../infrastructure/schemas/Booking";
import Offer from "../infrastructure/schemas/Offer";
import SiteContent from "../infrastructure/schemas/SiteContent";
import { escapeHtml, getMailTransporter } from "./contact";
import { ensureDefaultOffers } from "./offer";

export const FALLBACK_WHATSAPP_NUMBER = (
  process.env.WHATSAPP_STORE_NUMBER || ""
).replace(/[^0-9]/g, "");

export const VALID_BOOKING_STATUSES = [
  "Pending_Payment",
  "Pending_Confirmation",
  "Confirmed",
  "Checked_In",
  "Ongoing",
  "Completed",
  "Canceled",
  "No_Show",
  "Expired",
] as const;

export const VALID_PAYMENT_STATUSES = [
  "Awaiting_Bank_Transfer",
  "Proof_Submitted",
  "Resubmission_Required",
  "Paid",
  "Refunded",
  "Expired",
  "Pending_WhatsApp",
  "Pay_At_Hotel",
] as const;

export async function getAdminContactChannels(): Promise<{
  adminWhatsappDigits: string;
  adminWhatsappDisplay: string;
  adminEmail: string;
}> {
  let doc: any = null;
  try {
    doc = await SiteContent.findOne({ key: "main" })
      .select("contact.whatsappNumber contact.email")
      .lean();
  } catch {
    // Fallback to env vars
  }
  const rawWa =
    doc?.contact?.whatsappNumber || process.env.WHATSAPP_STORE_NUMBER || "";
  const adminWhatsappDigits = String(rawWa).replace(/[^0-9]/g, "");
  const adminEmail =
    doc?.contact?.email ||
    process.env.SUPPORT_EMAIL ||
    process.env.EMAIL_USER ||
    "support@staylux.com";
  return {
    adminWhatsappDigits,
    adminWhatsappDisplay: rawWa,
    adminEmail,
  };
}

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

/**
 * Builds a WhatsApp link routed STRICTLY to StayLux Admin (never to the hotel partner)
 * so guests can send their bank transfer proof for manual verification.
 */
export function buildAdminPaymentProofWhatsAppLink(params: {
  adminWhatsappDigits: string;
  bookingRef: string;
  hotelName: string;
  hotelLocation: string;
  roomName: string;
  roomsCount: number;
  firstName: string;
  lastName: string;
  arrivalDate: Date;
  departureDate: Date;
  nights: number;
  totalPrice: number;
  discountAmount: number;
  promoCode?: string;
}): string {
  const cleanDigits = (params.adminWhatsappDigits || "").replace(/[^0-9]/g, "");
  if (cleanDigits.length < 7) return "";

  const lines = [
    `🏦 *StayLux Bank Transfer Payment Confirmation*`,
    `🔖 *Booking Ref:* ${params.bookingRef}`,
    `🏨 *Property:* ${params.hotelName} (${params.hotelLocation})`,
    `🛏️ *Room:* ${params.roomsCount} × ${params.roomName}`,
    `📅 *Dates:* ${params.arrivalDate.toISOString().slice(0, 10)} → ${params.departureDate
      .toISOString()
      .slice(0, 10)} (${params.nights} night${params.nights > 1 ? "s" : ""})`,
    `👤 *Guest:* ${params.firstName} ${params.lastName}`,
    params.discountAmount > 0
      ? `🎁 *Promo (${params.promoCode}):* -$${params.discountAmount}`
      : "",
    `💳 *Amount Transferred:* $${params.totalPrice} USD`,
    ``,
    `Hello StayLux Admin! I have completed the bank transfer for booking ${params.bookingRef}. Here is my payment slip/reference for manual confirmation.`,
  ].filter(Boolean);

  return `https://wa.me/${cleanDigits}?text=${encodeURIComponent(
    lines.join("\n")
  )}`;
}

/**
 * Builds a 1-click WhatsApp confirmation message for Admin to send to the Guest
 * after manually verifying their bank transfer.
 */
export function buildAdminGuestConfirmationWhatsAppLink(params: {
  guestPhone: string;
  bookingRef: string;
  hotelName: string;
  hotelLocation: string;
  roomName: string;
  roomsCount: number;
  firstName: string;
  arrivalDate: Date;
  departureDate: Date;
  totalPrice: number;
}): string {
  const cleanDigits = (params.guestPhone || "").replace(/[^0-9]/g, "");
  if (cleanDigits.length < 7) return "";

  const lines = [
    `✅ *StayLux Booking Confirmed!*`,
    `Hello ${params.firstName}, we have verified your bank transfer and confirmed your reservation:`,
    ``,
    `🔖 *Booking Ref:* ${params.bookingRef}`,
    `🏨 *Property:* ${params.hotelName} (${params.hotelLocation})`,
    `🛏️ *Room:* ${params.roomsCount} × ${params.roomName}`,
    `📅 *Check-in:* ${params.arrivalDate.toISOString().slice(0, 10)}`,
    `📅 *Check-out:* ${params.departureDate.toISOString().slice(0, 10)}`,
    `💳 *Paid:* $${params.totalPrice} USD (Bank Transfer Verified)`,
    ``,
    `Your official confirmation email & printable voucher are now ready in your StayLux account. Reply here anytime if you need assistance!`,
  ];

  return `https://wa.me/${cleanDigits}?text=${encodeURIComponent(
    lines.join("\n")
  )}`;
}

export function parseMoney(value: unknown): number {
  if (typeof value === "number") {
    return Number.isFinite(value) ? Math.max(0, Math.round(value * 100) / 100) : 0;
  }
  if (typeof value === "string") {
    const cleaned = value.replace(/[^0-9.-]/g, "");
    const parsed = Number.parseFloat(cleaned);
    return Number.isFinite(parsed) ? Math.max(0, Math.round(parsed * 100) / 100) : 0;
  }
  return 0;
}

export function computePayoutSchedule(
  arrivalDate: Date,
  settings: {
    freeCancellationDays: number;
    payoutReleaseRule: "within_24h" | "after_cancel_cutoff" | "after_checkin";
    payoutCycleHours?: number;
    payoutGraceDays?: number;
  },
  confirmedAt?: Date
): {
  payoutReleaseDate: Date;
  payoutDueDate: Date;
  initialPayoutStatus: "Escrow_Held" | "Payable";
} {
  const now = confirmedAt ? new Date(confirmedAt) : new Date();
  const cycleHours = Math.max(1, Number(settings.payoutCycleHours ?? 24));
  const arrival = new Date(arrivalDate);
  const release = new Date(now);

  if (settings.payoutReleaseRule === "after_checkin") {
    release.setTime(arrival.getTime());
    release.setDate(release.getDate() + 1);
  } else if (settings.payoutReleaseRule === "after_cancel_cutoff") {
    // Release 1 day after the guest's free cancellation cutoff closes
    const offsetDays = Math.max(0, Number(settings.freeCancellationDays ?? 7) - 1);
    release.setTime(arrival.getTime());
    release.setDate(release.getDate() - offsetDays);
  } else {
    // Default "within_24h": Admin remits verified hotel partner net payouts every 24h
    release.setTime(now.getTime());
  }

  // Due every 24h (configurable via payoutCycleHours) from release timestamp
  const due = new Date(release.getTime() + cycleHours * 3_600_000);
  const initialPayoutStatus = release <= now ? "Payable" : "Escrow_Held";

  return {
    payoutReleaseDate: release,
    payoutDueDate: due,
    initialPayoutStatus,
  };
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
  priceLabel?: string;
  whatsappUrl?: string;
  whatsappLabel?: string;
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
        <p style="margin:0 0 8px;"><strong>Property:</strong> ${escapeHtml(opts.hotelName)}</p>
        <p style="margin:0 0 8px;"><strong>Room:</strong> ${escapeHtml(qtyPrefix + opts.roomName)}</p>
        <p style="margin:0 0 8px;"><strong>Check-in:</strong> ${opts.arrivalDate.toDateString()}</p>
        <p style="margin:0 0 8px;"><strong>Check-out:</strong> ${opts.departureDate.toDateString()}</p>
        <p style="margin:0 0 8px;"><strong>${escapeHtml(opts.priceLabel || "Total")}:</strong> $${escapeHtml(String(opts.totalPrice))} USD</p>
        <p style="margin:0 0 12px;"><strong>Status:</strong> ${escapeHtml(opts.statusLabel)}</p>
        ${
          opts.extraNote
            ? `<p style="margin:0 0 16px;padding:10px 12px;background:#fef3c7;border-radius:8px;font-size:13px;">${escapeHtml(opts.extraNote)}</p>`
            : ""
        }
        ${
          opts.whatsappUrl
            ? `<a href="${opts.whatsappUrl}" style="display:inline-block;background:#16a34a;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600;">${escapeHtml(opts.whatsappLabel || "Contact StayLux Support on WhatsApp")}</a>`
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
  const netAmt = parseMoney(booking.hotelNetAmount);
  const finalAmt = parseMoney(booking.finalAmount ?? booking.payment);
  const isInactive =
    ["Canceled", "No_Show", "Expired"].includes(booking.status) ||
    ["Refund_Pending", "Refunded"].includes(booking.refundStatus) ||
    booking.paymentStatus === "Refunded";

  if (booking.commissionStatus !== "Paid") {
    if (isInactive || finalAmt <= 0) {
      booking.commissionStatus = "Waived";
    } else if (
      ["Confirmed", "Checked_In", "Completed", "Ongoing"].includes(booking.status)
    ) {
      booking.commissionStatus = "Due";
    } else {
      booking.commissionStatus = "Pending";
    }
  }

  if (booking.payoutStatus !== "Paid_To_Hotel") {
    if (isInactive || finalAmt <= 0 || netAmt <= 0) {
      booking.payoutStatus = "Voided";
      booking.payoutDueDate = null;
    } else if (
      booking.paymentStatus !== "Paid" &&
      booking.adminConfirmed !== true
    ) {
      booking.payoutStatus = "Pending_Payment";
    }
  }
}

export async function expireOverdueUnpaidBookings(
  filter: Record<string, any> = {}
) {
  const now = new Date();
  const overdueQuery = {
    ...filter,
    status: { $in: ["Pending_Payment", "Pending_Confirmation"] },
    paymentStatus: {
      $in: [
        "Awaiting_Bank_Transfer",
        "Resubmission_Required",
        "Pending_WhatsApp",
      ],
    },
    paymentExpiresAt: { $ne: null, $lt: now },
  };

  const overdueDocs: any[] = await Booking.find(overdueQuery)
    .select("_id paymentStatus promoCode")
    .lean();

  if (overdueDocs.length === 0) return 0;

  const resubmissionIds = overdueDocs
    .filter((b) => b.paymentStatus === "Resubmission_Required")
    .map((b) => b._id);
  const initialHoldIds = overdueDocs
    .filter((b) => b.paymentStatus !== "Resubmission_Required")
    .map((b) => b._id);

  const updates: Promise<any>[] = [];

  if (resubmissionIds.length > 0) {
    updates.push(
      Booking.updateMany(
        { _id: { $in: resubmissionIds } },
        {
          $set: {
            status: "Canceled",
            paymentStatus: "Expired",
            payoutStatus: "Voided",
            payoutDueDate: null,
            commissionStatus: "Waived",
            canceledBy: "system",
            cancellationReason:
              "Canceled automatically: corrected bank slip was not resubmitted within 12 hours.",
          },
        }
      )
    );
  }

  if (initialHoldIds.length > 0) {
    updates.push(
      Booking.updateMany(
        { _id: { $in: initialHoldIds } },
        {
          $set: {
            status: "Canceled",
            paymentStatus: "Expired",
            payoutStatus: "Voided",
            payoutDueDate: null,
            commissionStatus: "Waived",
            canceledBy: "system",
            cancellationReason:
              "Canceled automatically: unpaid bank transfer hold expired after 12 hours.",
          },
        }
      )
    );
  }

  // Release promo code redemption counts for auto-canceled unpaid holds
  const promoCounts: Record<string, number> = {};
  for (const doc of overdueDocs) {
    if (doc.promoCode) {
      promoCounts[doc.promoCode] = (promoCounts[doc.promoCode] || 0) + 1;
    }
  }
  for (const [code, qty] of Object.entries(promoCounts)) {
    updates.push(
      Offer.updateOne(
        { code, usedCount: { $gte: qty } },
        { $inc: { usedCount: -qty } }
      ).catch(() => {})
    );
  }

  await Promise.all(updates);
  return overdueDocs.length;
}

/**
 * Synchronizes booking lifecycle transitions & hardens financial invariants without external cron:
 * 1. Cancels unpaid bank transfer holds & un-resubmitted rejected slips past paymentExpiresAt (releasing held rooms automatically)
 * 2. Marks past active stays Completed
 * 3. Voids payouts for canceled/expired/refunded OR zero-amount ($0) bookings (never Overdue!)
 * 4. Keeps unpaid bookings in Pending_Payment (never Payable/Overdue!)
 * 5. Promotes Escrow_Held -> Payable once payoutReleaseDate passes (only for paid, net > 0 bookings)
 * 6. Flags Payable -> Overdue once the 24h payoutDueDate passes (only for paid, net > 0 bookings)
 */
export async function syncBookingLifecycleStatuses(
  filter: Record<string, any>
) {
  const now = new Date();

  await Promise.all([
    // 1. Cancel unpaid holds & overdue slip resubmissions past paymentExpiresAt
    expireOverdueUnpaidBookings(filter),
    // 2. Mark past confirmed/checked-in stays Completed
    Booking.updateMany(
      {
        ...filter,
        status: { $in: ["Ongoing", "Confirmed", "Checked_In"] },
        departureDate: { $lt: now },
      },
      { $set: { status: "Completed" } }
    ),
    // 3a. Void payout on ANY canceled, no-show, expired, or refunded booking
    Booking.updateMany(
      {
        ...filter,
        payoutStatus: { $nin: ["Voided", "Paid_To_Hotel"] },
        $or: [
          { status: { $in: ["Canceled", "No_Show", "Expired"] } },
          { refundStatus: { $in: ["Refund_Pending", "Refunded"] } },
          { paymentStatus: "Refunded" },
        ],
      },
      {
        $set: {
          payoutStatus: "Voided",
          payoutDueDate: null,
          commissionStatus: "Waived",
        },
      }
    ),
    // 3b. Never mark $0 bookings as Escrow_Held, Payable, or Overdue
    Booking.updateMany(
      {
        ...filter,
        payoutStatus: { $in: ["Escrow_Held", "Payable", "Overdue"] },
        $or: [
          { hotelNetAmount: { $lte: 0 } },
          { finalAmount: { $lte: 0 } },
        ],
      },
      {
        $set: {
          payoutStatus: "Voided",
          payoutDueDate: null,
        },
      }
    ),
    // 4. Never allow unpaid active bookings into Escrow_Held/Payable/Overdue
    Booking.updateMany(
      {
        ...filter,
        status: { $nin: ["Canceled", "No_Show", "Expired"] },
        paymentStatus: { $ne: "Paid" },
        adminConfirmed: { $ne: true },
        payoutStatus: { $in: ["Escrow_Held", "Payable", "Overdue"] },
      },
      {
        $set: {
          payoutStatus: "Pending_Payment",
          payoutDueDate: null,
        },
      }
    ),
    // 5. Promote Escrow_Held -> Payable when release date arrives (strictly paid, active, net > 0)
    Booking.updateMany(
      {
        ...filter,
        status: { $nin: ["Canceled", "No_Show", "Expired"] },
        refundStatus: { $nin: ["Refund_Pending", "Refunded"] },
        hotelNetAmount: { $gt: 0 },
        finalAmount: { $gt: 0 },
        payoutStatus: "Escrow_Held",
        payoutReleaseDate: { $ne: null, $lte: now },
      },
      { $set: { payoutStatus: "Payable" } }
    ),
    // 6. Promote Payable -> Overdue once 24h payoutDueDate passes (strictly paid, active, net > 0)
    Booking.updateMany(
      {
        ...filter,
        status: { $nin: ["Canceled", "No_Show", "Expired"] },
        refundStatus: { $nin: ["Refund_Pending", "Refunded"] },
        hotelNetAmount: { $gt: 0 },
        finalAmount: { $gt: 0 },
        payoutStatus: "Payable",
        payoutDueDate: { $ne: null, $lt: now },
      },
      { $set: { payoutStatus: "Overdue" } }
    ),
  ]);
}

// Legacy alias kept for any existing imports
export const syncCompletedStatuses = syncBookingLifecycleStatuses;

/**
 * Strips all direct guest contact details & payment proof images before
 * returning booking records to Hotel Partners (Admin-mediated privacy wall).
 */
export function sanitizeBookingForPartner(doc: any) {
  const b = typeof doc?.toObject === "function" ? doc.toObject() : { ...doc };
  return {
    _id: b._id,
    bookingRef: b.bookingRef,
    hotelId: b.hotelId,
    guestName: `${b.firstName || ""} ${b.lastName || ""}`.trim() || "StayLux Guest",
    arrivalDate: b.arrivalDate,
    departureDate: b.departureDate,
    roomType: b.roomType,
    roomKey: b.roomKey,
    roomName: b.roomName,
    roomsCount: b.roomsCount || 1,
    adults: b.adults,
    children: b.children,
    specialRequests: b.specialRequests || "",
    promoCode: b.promoCode || "",
    subtotalAmount: b.subtotalAmount,
    discountAmount: b.discountAmount,
    finalAmount: b.finalAmount ?? Number(b.payment || 0),
    commissionRate: b.commissionRate,
    commissionAmount: b.commissionAmount,
    hotelNetAmount: b.hotelNetAmount,
    status: b.status,
    paymentStatus: b.paymentStatus,
    adminConfirmed: Boolean(b.adminConfirmed),
    payoutStatus: b.payoutStatus || "Pending_Payment",
    payoutReleaseDate: b.payoutReleaseDate || null,
    payoutDueDate: b.payoutDueDate || null,
    payoutPaidAt: b.payoutPaidAt || null,
    payoutReference: b.payoutReference || "",
    payoutProofImage: b.payoutProofImage || "",
    payoutProofNote: b.payoutProofNote || "",
    payoutReminderCount: b.payoutReminderCount || 0,
    lastPayoutReminderAt: b.lastPayoutReminderAt || null,
    payoutDisputeNote: b.payoutDisputeNote || "",
    payoutMessages: Array.isArray(b.payoutMessages) ? b.payoutMessages : [],
    canceledBy: b.canceledBy || null,
    cancellationReason: b.cancellationReason || "",
    createdAt: b.createdAt,
  };
}
