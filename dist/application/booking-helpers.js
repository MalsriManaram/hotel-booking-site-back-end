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
exports.parseMoney = parseMoney;
exports.computePayoutSchedule = computePayoutSchedule;
exports.sendBookingEmail = sendBookingEmail;
exports.syncCommissionStatusForBooking = syncCommissionStatusForBooking;
exports.expireOverdueUnpaidBookings = expireOverdueUnpaidBookings;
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
    "Resubmission_Required",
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
function parseMoney(value) {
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
function computePayoutSchedule(arrivalDate, settings, confirmedAt) {
    const now = confirmedAt ? new Date(confirmedAt) : new Date();
    const cycleHours = Math.max(1, Number(settings.payoutCycleHours ?? 24));
    const arrival = new Date(arrivalDate);
    const release = new Date(now);
    if (settings.payoutReleaseRule === "after_checkin") {
        release.setTime(arrival.getTime());
        release.setDate(release.getDate() + 1);
    }
    else if (settings.payoutReleaseRule === "after_cancel_cutoff") {
        // Release 1 day after the guest's free cancellation cutoff closes
        const offsetDays = Math.max(0, Number(settings.freeCancellationDays ?? 7) - 1);
        release.setTime(arrival.getTime());
        release.setDate(release.getDate() - offsetDays);
    }
    else {
        // Default "within_24h": Admin remits verified hotel partner net payouts every 24h
        release.setTime(now.getTime());
    }
    // Due every 24h (configurable via payoutCycleHours) from release timestamp
    const due = new Date(release.getTime() + cycleHours * 3600000);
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
    const netAmt = parseMoney(booking.hotelNetAmount);
    const finalAmt = parseMoney(booking.finalAmount ?? booking.payment);
    const isInactive = ["Canceled", "No_Show", "Expired"].includes(booking.status) ||
        ["Refund_Pending", "Refunded"].includes(booking.refundStatus) ||
        booking.paymentStatus === "Refunded";
    if (booking.commissionStatus !== "Paid") {
        if (isInactive || finalAmt <= 0) {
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
        if (isInactive || finalAmt <= 0 || netAmt <= 0) {
            booking.payoutStatus = "Voided";
            booking.payoutDueDate = null;
        }
        else if (booking.paymentStatus !== "Paid" &&
            booking.adminConfirmed !== true) {
            booking.payoutStatus = "Pending_Payment";
        }
    }
}
async function expireOverdueUnpaidBookings(filter = {}) {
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
    const overdueDocs = await Booking_1.default.find(overdueQuery)
        .select("_id paymentStatus promoCode")
        .lean();
    if (overdueDocs.length === 0)
        return 0;
    const resubmissionIds = overdueDocs
        .filter((b) => b.paymentStatus === "Resubmission_Required")
        .map((b) => b._id);
    const initialHoldIds = overdueDocs
        .filter((b) => b.paymentStatus !== "Resubmission_Required")
        .map((b) => b._id);
    const updates = [];
    if (resubmissionIds.length > 0) {
        updates.push(Booking_1.default.updateMany({ _id: { $in: resubmissionIds } }, {
            $set: {
                status: "Canceled",
                paymentStatus: "Expired",
                payoutStatus: "Voided",
                payoutDueDate: null,
                commissionStatus: "Waived",
                canceledBy: "system",
                cancellationReason: "Canceled automatically: corrected bank slip was not resubmitted within 12 hours.",
            },
        }));
    }
    if (initialHoldIds.length > 0) {
        updates.push(Booking_1.default.updateMany({ _id: { $in: initialHoldIds } }, {
            $set: {
                status: "Canceled",
                paymentStatus: "Expired",
                payoutStatus: "Voided",
                payoutDueDate: null,
                commissionStatus: "Waived",
                canceledBy: "system",
                cancellationReason: "Canceled automatically: unpaid bank transfer hold expired after 12 hours.",
            },
        }));
    }
    // Release promo code redemption counts for auto-canceled unpaid holds
    const promoCounts = {};
    for (const doc of overdueDocs) {
        if (doc.promoCode) {
            promoCounts[doc.promoCode] = (promoCounts[doc.promoCode] || 0) + 1;
        }
    }
    for (const [code, qty] of Object.entries(promoCounts)) {
        updates.push(Offer_1.default.updateOne({ code, usedCount: { $gte: qty } }, { $inc: { usedCount: -qty } }).catch(() => { }));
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
async function syncBookingLifecycleStatuses(filter) {
    const now = new Date();
    await Promise.all([
        // 1. Cancel unpaid holds & overdue slip resubmissions past paymentExpiresAt
        expireOverdueUnpaidBookings(filter),
        // 2. Mark past confirmed/checked-in stays Completed
        Booking_1.default.updateMany({
            ...filter,
            status: { $in: ["Ongoing", "Confirmed", "Checked_In"] },
            departureDate: { $lt: now },
        }, { $set: { status: "Completed" } }),
        // 3a. Void payout on ANY canceled, no-show, expired, or refunded booking
        Booking_1.default.updateMany({
            ...filter,
            payoutStatus: { $nin: ["Voided", "Paid_To_Hotel"] },
            $or: [
                { status: { $in: ["Canceled", "No_Show", "Expired"] } },
                { refundStatus: { $in: ["Refund_Pending", "Refunded"] } },
                { paymentStatus: "Refunded" },
            ],
        }, {
            $set: {
                payoutStatus: "Voided",
                payoutDueDate: null,
                commissionStatus: "Waived",
            },
        }),
        // 3b. Never mark $0 bookings as Escrow_Held, Payable, or Overdue
        Booking_1.default.updateMany({
            ...filter,
            payoutStatus: { $in: ["Escrow_Held", "Payable", "Overdue"] },
            $or: [
                { hotelNetAmount: { $lte: 0 } },
                { finalAmount: { $lte: 0 } },
            ],
        }, {
            $set: {
                payoutStatus: "Voided",
                payoutDueDate: null,
            },
        }),
        // 4. Never allow unpaid active bookings into Escrow_Held/Payable/Overdue
        Booking_1.default.updateMany({
            ...filter,
            status: { $nin: ["Canceled", "No_Show", "Expired"] },
            paymentStatus: { $ne: "Paid" },
            adminConfirmed: { $ne: true },
            payoutStatus: { $in: ["Escrow_Held", "Payable", "Overdue"] },
        }, {
            $set: {
                payoutStatus: "Pending_Payment",
                payoutDueDate: null,
            },
        }),
        // 5. Promote Escrow_Held -> Payable when release date arrives (strictly paid, active, net > 0)
        Booking_1.default.updateMany({
            ...filter,
            status: { $nin: ["Canceled", "No_Show", "Expired"] },
            refundStatus: { $nin: ["Refund_Pending", "Refunded"] },
            hotelNetAmount: { $gt: 0 },
            finalAmount: { $gt: 0 },
            payoutStatus: "Escrow_Held",
            payoutReleaseDate: { $ne: null, $lte: now },
        }, { $set: { payoutStatus: "Payable" } }),
        // 6. Promote Payable -> Overdue once 24h payoutDueDate passes (strictly paid, active, net > 0)
        Booking_1.default.updateMany({
            ...filter,
            status: { $nin: ["Canceled", "No_Show", "Expired"] },
            refundStatus: { $nin: ["Refund_Pending", "Refunded"] },
            hotelNetAmount: { $gt: 0 },
            finalAmount: { $gt: 0 },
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
