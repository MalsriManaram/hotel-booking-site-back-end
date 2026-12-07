"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.syncCompletedStatuses = exports.VALID_PAYMENT_STATUSES = exports.VALID_BOOKING_STATUSES = exports.FALLBACK_WHATSAPP_NUMBER = void 0;
exports.getAdminContactChannels = getAdminContactChannels;
exports.evaluatePromoCode = evaluatePromoCode;
exports.generateBookingRef = generateBookingRef;
exports.buildAdminPaymentProofWhatsAppLink = buildAdminPaymentProofWhatsAppLink;
exports.buildAdminGuestConfirmationWhatsAppLink = buildAdminGuestConfirmationWhatsAppLink;
exports.computePayoutSchedule = computePayoutSchedule;
exports.sendBookingEmail = sendBookingEmail;
exports.syncCommissionStatusForBooking = syncCommissionStatusForBooking;
exports.syncBookingLifecycleStatuses = syncBookingLifecycleStatuses;
exports.sanitizeBookingForPartner = sanitizeBookingForPartner;
const Booking_1 = __importDefault(require("../infrastructure/schemas/Booking"));
const Offer_1 = __importDefault(require("../infrastructure/schemas/Offer"));
const SiteContent_1 = __importDefault(require("../infrastructure/schemas/SiteContent"));
const contact_1 = require("./contact");
const offer_1 = require("./offer");
exports.FALLBACK_WHATSAPP_NUMBER = (process.env.WHATSAPP_STORE_NUMBER || "").replace(/[^0-9]/g, "");
exports.VALID_BOOKING_STATUSES = [
    "Pending_Payment",
    "Pending_Confirmation",
    "Confirmed",
    "Checked_In",
    "Ongoing",
    "Completed",
    "Canceled",
    "No_Show",
    "Expired",
];
exports.VALID_PAYMENT_STATUSES = [
    "Awaiting_Bank_Transfer",
    "Proof_Submitted",
    "Paid",
    "Refunded",
    "Expired",
    "Pending_WhatsApp",
    "Pay_At_Hotel",
];
async function getAdminContactChannels() {
    let doc = null;
    try {
        doc = await SiteContent_1.default.findOne({ key: "main" })
            .select("contact.whatsappNumber contact.email")
            .lean();
    }
    catch {
        // Fallback to env vars
    }
    const rawWa = doc?.contact?.whatsappNumber || process.env.WHATSAPP_STORE_NUMBER || "";
    const adminWhatsappDigits = String(rawWa).replace(/[^0-9]/g, "");
    const adminEmail = doc?.contact?.email ||
        process.env.SUPPORT_EMAIL ||
        process.env.EMAIL_USER ||
        "support@staylux.com";
    return {
        adminWhatsappDigits,
        adminWhatsappDisplay: rawWa,
        adminEmail,
    };
}
async function evaluatePromoCode(codeRaw, subtotal, roomType, nights, hotelId, roomKey) {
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
    await (0, offer_1.ensureDefaultOffers)();
    const offer = await Offer_1.default.findOne({ code });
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
        const allowed = offer.allowedRoomTypes.map((r) => r.toLowerCase());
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
    const discountAmount = Math.round(((subtotal * discountPercent) / 100) * 100) / 100;
    const scope = offer.scope === "hotel" ? "hotel" : "platform";
    const fundedBy = offer.fundedBy === "hotel" || scope === "hotel" ? "hotel" : "platform";
    return {
        valid: true,
        code,
        discountPercent,
        discountAmount,
        fundedBy,
        scope,
    };
}
function generateBookingRef() {
    const now = new Date();
    const ym = `${String(now.getFullYear()).slice(-2)}${String(now.getMonth() + 1).padStart(2, "0")}`;
    const rand = Math.floor(1000 + Math.random() * 9000);
    return `SLX-${ym}-${rand}`;
}
/**
 * Builds a WhatsApp link routed STRICTLY to StayLux Admin (never to the hotel partner)
 * so guests can send their bank transfer proof for manual verification.
 */
function buildAdminPaymentProofWhatsAppLink(params) {
    const cleanDigits = (params.adminWhatsappDigits || "").replace(/[^0-9]/g, "");
    if (cleanDigits.length < 7)
        return "";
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
    return `https://wa.me/${cleanDigits}?text=${encodeURIComponent(lines.join("\n"))}`;
}
/**
 * Builds a 1-click WhatsApp confirmation message for Admin to send to the Guest
 * after manually verifying their bank transfer.
 */
function buildAdminGuestConfirmationWhatsAppLink(params) {
    const cleanDigits = (params.guestPhone || "").replace(/[^0-9]/g, "");
    if (cleanDigits.length < 7)
        return "";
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
    return `https://wa.me/${cleanDigits}?text=${encodeURIComponent(lines.join("\n"))}`;
}
function computePayoutSchedule(arrivalDate, settings) {
    const arrival = new Date(arrivalDate);
    const release = new Date(arrival);
    if (settings.payoutReleaseRule === "after_checkin") {
        release.setDate(release.getDate() + 1);
    }
    else {
        // Release 1 day after the guest's free cancellation cutoff closes
        const offsetDays = Math.max(0, Number(settings.freeCancellationDays ?? 7) - 1);
        release.setDate(release.getDate() - offsetDays);
    }
    const due = new Date(release);
    due.setDate(due.getDate() + Math.max(1, Number(settings.payoutGraceDays ?? 3)));
    const now = new Date();
    const initialPayoutStatus = release <= now ? "Payable" : "Escrow_Held";
    return {
        payoutReleaseDate: release,
        payoutDueDate: due,
        initialPayoutStatus,
    };
}
async function sendBookingEmail(opts) {
    const transporter = (0, contact_1.getMailTransporter)();
    if (!transporter || !opts.to)
        return;
    const fromAddr = process.env.EMAIL_FROM || process.env.EMAIL_USER;
    const qtyPrefix = opts.roomsCount && opts.roomsCount > 1 ? `${opts.roomsCount} × ` : "";
    const html = `
  <div style="font-family:system-ui,-apple-system,sans-serif;background:#f6f8fa;padding:24px;">
    <div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:14px;overflow:hidden;box-shadow:0 4px 14px rgba(0,0,0,0.06);">
      <div style="background:#000000;color:#ffffff;padding:20px 28px;">
        <h2 style="margin:0;color:#f7b436;">StayLux</h2>
        <p style="margin:4px 0 0;font-size:14px;color:#d1d5db;">${(0, contact_1.escapeHtml)(opts.heading)}</p>
      </div>
      <div style="padding:24px 28px;color:#111827;line-height:1.6;">
        <p style="margin:0 0 12px;"><strong>Reference:</strong> ${(0, contact_1.escapeHtml)(opts.bookingRef)}</p>
        <p style="margin:0 0 8px;"><strong>Property:</strong> ${(0, contact_1.escapeHtml)(opts.hotelName)}</p>
        <p style="margin:0 0 8px;"><strong>Room:</strong> ${(0, contact_1.escapeHtml)(qtyPrefix + opts.roomName)}</p>
        <p style="margin:0 0 8px;"><strong>Check-in:</strong> ${opts.arrivalDate.toDateString()}</p>
        <p style="margin:0 0 8px;"><strong>Check-out:</strong> ${opts.departureDate.toDateString()}</p>
        <p style="margin:0 0 8px;"><strong>${(0, contact_1.escapeHtml)(opts.priceLabel || "Total")}:</strong> $${(0, contact_1.escapeHtml)(String(opts.totalPrice))} USD</p>
        <p style="margin:0 0 12px;"><strong>Status:</strong> ${(0, contact_1.escapeHtml)(opts.statusLabel)}</p>
        ${opts.extraNote
        ? `<p style="margin:0 0 16px;padding:10px 12px;background:#fef3c7;border-radius:8px;font-size:13px;">${(0, contact_1.escapeHtml)(opts.extraNote)}</p>`
        : ""}
        ${opts.whatsappUrl
        ? `<a href="${opts.whatsappUrl}" style="display:inline-block;background:#16a34a;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600;">${(0, contact_1.escapeHtml)(opts.whatsappLabel || "Contact StayLux Support on WhatsApp")}</a>`
        : ""}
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
function syncCommissionStatusForBooking(booking) {
    if (booking.commissionStatus !== "Paid") {
        if (["Canceled", "No_Show", "Expired"].includes(booking.status)) {
            booking.commissionStatus = "Waived";
        }
        else if (["Confirmed", "Checked_In", "Completed", "Ongoing"].includes(booking.status)) {
            booking.commissionStatus = "Due";
        }
        else {
            booking.commissionStatus = "Pending";
        }
    }
    if (booking.payoutStatus !== "Paid_To_Hotel") {
        if (["Canceled", "No_Show", "Expired"].includes(booking.status)) {
            booking.payoutStatus = "Voided";
        }
    }
}
/**
 * Synchronizes booking lifecycle transitions cleanly without external cron:
 * 1. Expires unpaid 12h bank transfer holds (releasing held rooms automatically)
 * 2. Marks past active stays Completed
 * 3. Promotes Escrow_Held -> Payable once payoutReleaseDate passes
 * 4. Flags Payable -> Overdue once payoutDueDate passes
 */
async function syncBookingLifecycleStatuses(filter) {
    const now = new Date();
    await Promise.all([
        Booking_1.default.updateMany({
            ...filter,
            status: { $in: ["Pending_Payment", "Pending_Confirmation"] },
            paymentStatus: { $in: ["Awaiting_Bank_Transfer", "Pending_WhatsApp"] },
            paymentExpiresAt: { $ne: null, $lt: now },
        }, {
            $set: {
                status: "Expired",
                paymentStatus: "Expired",
                payoutStatus: "Voided",
                commissionStatus: "Waived",
                canceledBy: "system",
                cancellationReason: "Unpaid bank transfer hold expired automatically",
            },
        }),
        Booking_1.default.updateMany({
            ...filter,
            status: { $in: ["Ongoing", "Confirmed", "Checked_In"] },
            departureDate: { $lt: now },
        }, { $set: { status: "Completed" } }),
        Booking_1.default.updateMany({
            ...filter,
            payoutStatus: "Escrow_Held",
            payoutReleaseDate: { $ne: null, $lte: now },
        }, { $set: { payoutStatus: "Payable" } }),
        Booking_1.default.updateMany({
            ...filter,
            payoutStatus: "Payable",
            payoutDueDate: { $ne: null, $lt: now },
        }, { $set: { payoutStatus: "Overdue" } }),
    ]);
}
// Legacy alias kept for any existing imports
exports.syncCompletedStatuses = syncBookingLifecycleStatuses;
/**
 * Strips all direct guest contact details & payment proof images before
 * returning booking records to Hotel Partners (Admin-mediated privacy wall).
 */
function sanitizeBookingForPartner(doc) {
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
        payoutReminderCount: b.payoutReminderCount || 0,
        lastPayoutReminderAt: b.lastPayoutReminderAt || null,
        canceledBy: b.canceledBy || null,
        cancellationReason: b.cancellationReason || "",
        createdAt: b.createdAt,
    };
}
