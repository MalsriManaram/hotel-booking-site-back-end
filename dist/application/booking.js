"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.deleteBookingAdmin = exports.markBookingRefundedAdmin = exports.updateBookingStatusAdmin = exports.getAllBookings = exports.cancelBooking = exports.getBookingsbyUserId = exports.getPartnerBookings = exports.getBookingsbyHotelId = exports.submitPaymentProof = exports.createBooking = exports.validatePromoEndpoint = exports.evaluatePromoCode = void 0;
const mongoose_1 = __importDefault(require("mongoose"));
const Booking_1 = __importDefault(require("../infrastructure/schemas/Booking"));
const Hotel_1 = __importStar(require("../infrastructure/schemas/Hotel"));
const PlatformSettings_1 = require("../infrastructure/schemas/PlatformSettings");
const booking_1 = require("../domain/dtos/booking");
const validation_error_1 = __importDefault(require("../domain/errors/validation-error"));
const not_found_error_1 = __importDefault(require("../domain/errors/not-found-error"));
const forbidden_error_1 = __importDefault(require("../domain/errors/forbidden-error"));
const authorization_middleware_1 = require("../api/middlewares/authorization-middleware");
const Offer_1 = __importDefault(require("../infrastructure/schemas/Offer"));
const availability_1 = require("./availability");
const logger_1 = __importDefault(require("../infrastructure/logger"));
const booking_helpers_1 = require("./booking-helpers");
var booking_helpers_2 = require("./booking-helpers");
Object.defineProperty(exports, "evaluatePromoCode", { enumerable: true, get: function () { return booking_helpers_2.evaluatePromoCode; } });
// Per-hotel FIFO lock to prevent concurrent last-room overbooking (TOCTOU race)
const hotelBookingLocks = new Map();
async function withHotelBookingLock(hotelId, task) {
    const prev = hotelBookingLocks.get(hotelId) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => {
        release = resolve;
    });
    const chained = prev.then(() => current);
    hotelBookingLocks.set(hotelId, chained);
    await prev;
    try {
        return await task();
    }
    finally {
        release();
        if (hotelBookingLocks.get(hotelId) === chained) {
            hotelBookingLocks.delete(hotelId);
        }
    }
}
const validatePromoEndpoint = async (req, res, next) => {
    try {
        const { promoCode, subtotal = 0, roomType = "single", roomKey = "", nights = 1, hotelId = "", } = req.body;
        const evaluation = await (0, booking_helpers_1.evaluatePromoCode)(String(promoCode || ""), Number(subtotal) || 0, String(roomType || "single"), Number(nights) || 1, hotelId ? String(hotelId) : undefined, roomKey ? String(roomKey) : undefined);
        if (!evaluation.valid) {
            res.status(400).json({
                valid: false,
                message: evaluation.reason || "Invalid promo code",
            });
            return;
        }
        res.status(200).json(evaluation);
    }
    catch (error) {
        next(error);
    }
};
exports.validatePromoEndpoint = validatePromoEndpoint;
const createBooking = async (req, res, next) => {
    try {
        const parsed = booking_1.CreateBookingDTO.safeParse(req.body);
        if (!parsed.success) {
            throw new validation_error_1.default(parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", "));
        }
        const data = parsed.data;
        const userId = req?.auth?.userId;
        const hotelDoc = await Hotel_1.default.findById(data.hotelId);
        if (!hotelDoc) {
            throw new not_found_error_1.default("Selected hotel does not exist");
        }
        if ((hotelDoc.approvalStatus && hotelDoc.approvalStatus !== "approved") ||
            hotelDoc.isListed === false) {
            throw new validation_error_1.default("This hotel is not currently accepting online reservations.");
        }
        const hotel = (0, Hotel_1.normalizeHotelDoc)(hotelDoc, { includePrivateContact: true });
        const arrival = (0, availability_1.startOfDay)(data.arrivalDate);
        const departure = (0, availability_1.startOfDay)(data.departureDate);
        if (isNaN(arrival.getTime()) || isNaN(departure.getTime())) {
            throw new validation_error_1.default("Invalid arrival or departure date");
        }
        const todayStart = (0, availability_1.startOfDay)(new Date());
        if (arrival < new Date(todayStart.getTime() - 43200000)) {
            throw new validation_error_1.default("Arrival date cannot be in the past");
        }
        if (departure <= arrival) {
            throw new validation_error_1.default("Departure date must be after arrival date");
        }
        const nights = Math.max(1, Math.round((departure.getTime() - arrival.getTime()) / 86400000));
        const roomTypes = Array.isArray(hotel.roomTypes) ? hotel.roomTypes : [];
        if (roomTypes.length === 0) {
            throw new validation_error_1.default("This property currently has no active room categories available.");
        }
        const requestedRoomIdentifier = (data.roomKey || data.roomType || "").toLowerCase();
        const matchedRoom = (0, availability_1.findMatchingRoomType)(roomTypes, requestedRoomIdentifier);
        if (!matchedRoom) {
            throw new validation_error_1.default("Selected room category does not exist on this hotel");
        }
        const roomsCount = Math.max(1, Number(data.roomsCount) || 1);
        const normalizedRoomKey = matchedRoom.roomKey || matchedRoom.type;
        const subtotal = Math.round(nights * roomsCount * Number(matchedRoom.price || hotel.price) * 100) / 100;
        const [platformSettings, adminChannels] = await Promise.all([
            (0, PlatformSettings_1.getCachedPlatformSettings)(),
            (0, booking_helpers_1.getAdminContactChannels)(),
        ]);
        const holdHours = Math.max(1, Number(platformSettings.paymentHoldHours ?? 12));
        const maxHoldDate = new Date(Date.now() + holdHours * 3600000);
        const arrivalCutoff = new Date(arrival.getTime() + 12 * 3600000);
        const paymentExpiresAt = maxHoldDate < arrivalCutoff ? maxHoldDate : arrivalCutoff;
        const { created, adminWhatsappUrl } = await withHotelBookingLock(String(hotel._id), async () => {
            await (0, availability_1.assertRoomAvailability)({
                hotelId: data.hotelId,
                roomTypes,
                matchedRoom,
                arrival,
                departure,
                roomsCount,
            });
            const promoEvalInner = await (0, booking_helpers_1.evaluatePromoCode)(data.promoCode || "", subtotal, matchedRoom.type || normalizedRoomKey, nights, String(hotel._id), normalizedRoomKey);
            if (data.promoCode && !promoEvalInner.valid) {
                throw new validation_error_1.default(promoEvalInner.reason || "Invalid promo code");
            }
            let promoReserved = false;
            if (promoEvalInner.valid && promoEvalInner.code) {
                const claimed = await Offer_1.default.findOneAndUpdate({
                    code: promoEvalInner.code,
                    isActive: true,
                    $or: [
                        { maxUses: null },
                        { maxUses: { $exists: false } },
                        { maxUses: { $lte: 0 } },
                        { $expr: { $lt: ["$usedCount", "$maxUses"] } },
                    ],
                }, { $inc: { usedCount: 1 } }, { new: true });
                if (!claimed) {
                    throw new validation_error_1.default(`Promo code ${promoEvalInner.code} has reached its redemption limit.`);
                }
                promoReserved = true;
            }
            const finalPriceInner = Math.max(1, Math.round((subtotal - promoEvalInner.discountAmount) * 100) / 100);
            const commissionRateInner = hotel.commissionRate !== null && hotel.commissionRate !== undefined
                ? Number(hotel.commissionRate)
                : Number(platformSettings.defaultCommissionRate ?? 10);
            const commissionAmountInner = Math.round(((finalPriceInner * commissionRateInner) / 100) * 100) / 100;
            const hotelNetAmountInner = Math.round(Math.max(0, finalPriceInner - commissionAmountInner) * 100) / 100;
            const bookingRefInner = (0, booking_helpers_1.generateBookingRef)();
            const adminWaUrl = (0, booking_helpers_1.buildAdminPaymentProofWhatsAppLink)({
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
                const createdDoc = await Booking_1.default.create({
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
            }
            catch (createErr) {
                if (promoReserved && promoEvalInner.code) {
                    Offer_1.default.updateOne({ code: promoEvalInner.code, usedCount: { $gt: 0 } }, { $inc: { usedCount: -1 } }).catch(() => { });
                }
                throw createErr;
            }
        });
        // Per Admin-Mediated workflow: NO "Booking Confirmed" email is sent at creation.
        // Official confirmation email is triggered ONLY after Admin manually verifies the bank transfer.
        res.status(201).json({
            message: "Reservation held for bank transfer. Complete payment within the hold window and submit proof to StayLux Admin.",
            booking: created,
            bankDetails: platformSettings.bankDetails,
            paymentHoldHours: holdHours,
            freeCancellationDays: platformSettings.freeCancellationDays,
            adminWhatsappUrl,
            adminSupportEmail: adminChannels.adminEmail,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.createBooking = createBooking;
const submitPaymentProof = async (req, res, next) => {
    try {
        const { id } = req.params;
        const userId = req?.auth?.userId;
        const paymentReference = String(req.body?.paymentReference || "").trim().slice(0, 120);
        const paymentProofImage = String(req.body?.paymentProofImage || "").trim();
        if (paymentReference.length < 3 && !paymentProofImage) {
            throw new validation_error_1.default("Please enter your bank transfer reference number or upload a payment slip image.");
        }
        if (paymentProofImage &&
            !/^(?:https?:\/\/|data:image\/(?:png|jpe?g|webp|gif|avif);base64,)/i.test(paymentProofImage)) {
            throw new validation_error_1.default("Invalid payment slip image format");
        }
        const booking = await Booking_1.default.findById(id).populate({
            path: "hotelId",
            model: "Hotel",
            select: "name location",
        });
        if (!booking) {
            throw new not_found_error_1.default("Booking not found");
        }
        if (booking.userId !== userId) {
            throw new forbidden_error_1.default("You can only submit payment proof for your own bookings");
        }
        if (["Canceled", "Expired", "No_Show"].includes(booking.status)) {
            throw new validation_error_1.default("This booking is no longer active.");
        }
        if (booking.paymentStatus === "Paid" || booking.adminConfirmed) {
            throw new validation_error_1.default("This booking payment has already been verified.");
        }
        booking.paymentReference = paymentReference || booking.paymentReference;
        if (paymentProofImage) {
            booking.paymentProofImage = paymentProofImage;
        }
        booking.paymentProofSubmittedAt = new Date();
        booking.paymentStatus = "Proof_Submitted";
        await booking.save();
        const adminChannels = await (0, booking_helpers_1.getAdminContactChannels)();
        (0, booking_helpers_1.sendBookingEmail)({
            to: adminChannels.adminEmail,
            subject: `Bank Transfer Proof Submitted — ${booking.bookingRef}`,
            heading: "Guest Submitted Bank Transfer Proof",
            bookingRef: booking.bookingRef || String(booking._id),
            hotelName: booking.hotelId?.name || "StayLux Property",
            roomName: booking.roomName || booking.roomType,
            roomsCount: booking.roomsCount || 1,
            arrivalDate: new Date(booking.arrivalDate),
            departureDate: new Date(booking.departureDate),
            totalPrice: booking.finalAmount || booking.payment,
            statusLabel: `Proof Submitted (Ref: ${booking.paymentReference || "Slip Uploaded"})`,
            extraNote: `Guest: ${booking.firstName} ${booking.lastName} (${booking.email}, ${booking.phone}). Review & confirm in StayLux Admin Panel.`,
        }).catch((err) => logger_1.default.warn("Admin payment proof alert email skipped:", err?.message ?? err));
        res.status(200).json({
            message: "Payment proof submitted! StayLux Admin will verify your bank transfer and send your official confirmation shortly.",
            booking,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.submitPaymentProof = submitPaymentProof;
const getBookingsbyHotelId = async (req, res, next) => {
    try {
        const { id } = req.params;
        await (0, booking_helpers_1.syncBookingLifecycleStatuses)({ hotelId: id });
        const bookings = await Booking_1.default.find({ hotelId: id }).sort({ createdAt: -1 });
        res.status(200).json({ bookings });
    }
    catch (error) {
        next(error);
    }
};
exports.getBookingsbyHotelId = getBookingsbyHotelId;
const getPartnerBookings = async (req, res, next) => {
    try {
        const userId = req?.auth?.userId;
        const myHotels = await Hotel_1.default.find({ ownerId: userId }, { _id: 1 });
        const hotelIds = myHotels.map((h) => h._id);
        if (hotelIds.length === 0) {
            res.status(200).json({ bookings: [] });
            return;
        }
        await (0, booking_helpers_1.syncBookingLifecycleStatuses)({ hotelId: { $in: hotelIds } });
        const bookings = await Booking_1.default.find({ hotelId: { $in: hotelIds } })
            .populate({ path: "hotelId", model: "Hotel", select: "name location image" })
            .sort({ createdAt: -1 });
        // Strictly mask guest contact details & payment slips on the server
        res.status(200).json({
            bookings: bookings.map(booking_helpers_1.sanitizeBookingForPartner),
        });
    }
    catch (error) {
        next(error);
    }
};
exports.getPartnerBookings = getPartnerBookings;
const getBookingsbyUserId = async (req, res, next) => {
    try {
        const { id } = req.params;
        const requesterId = req?.auth?.userId;
        const adminAllowed = await (0, authorization_middleware_1.checkIsAdminRequest)(req);
        if (requesterId !== id && !adminAllowed) {
            throw new forbidden_error_1.default("You can only view your own bookings");
        }
        await (0, booking_helpers_1.syncBookingLifecycleStatuses)({ userId: id });
        const [bookings, settings, adminChannels] = await Promise.all([
            Booking_1.default.find({ userId: id })
                .populate({
                path: "hotelId",
                model: "Hotel",
                select: "name location image policies",
            })
                .sort({ createdAt: -1 }),
            (0, PlatformSettings_1.getCachedPlatformSettings)(),
            (0, booking_helpers_1.getAdminContactChannels)(),
        ]);
        res.status(200).json({
            bookings: bookings || [],
            bankDetails: settings.bankDetails,
            freeCancellationDays: settings.freeCancellationDays,
            adminWhatsappDigits: adminChannels.adminWhatsappDigits,
            adminSupportEmail: adminChannels.adminEmail,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.getBookingsbyUserId = getBookingsbyUserId;
const cancelBooking = async (req, res, next) => {
    try {
        const { bookingId, reason = "", refundBankDetails } = req.body;
        if (!bookingId || !mongoose_1.default.Types.ObjectId.isValid(String(bookingId))) {
            throw new validation_error_1.default("Valid bookingId is required");
        }
        const requesterId = req?.auth?.userId;
        const adminAllowed = await (0, authorization_middleware_1.checkIsAdminRequest)(req);
        const booking = await Booking_1.default.findById(bookingId).populate({
            path: "hotelId",
            model: "Hotel",
        });
        if (!booking) {
            throw new not_found_error_1.default("Booking not found");
        }
        // Strict Admin-mediated rule: Only the Guest (within policy) or Admin can cancel.
        // Hotel partners manage room inventory only and cannot cancel guest reservations.
        if (booking.userId !== requesterId && !adminAllowed) {
            throw new forbidden_error_1.default("You are not authorized to cancel this booking");
        }
        if (booking.status === "Canceled" || booking.status === "Expired") {
            throw new validation_error_1.default("Booking is already canceled or expired");
        }
        const settings = await (0, PlatformSettings_1.getCachedPlatformSettings)();
        const isPaidOrConfirmed = booking.paymentStatus === "Paid" ||
            booking.adminConfirmed === true ||
            ["Confirmed", "Checked_In", "Ongoing"].includes(booking.status);
        // Enforce 7-day pre-arrival cutoff for paid guest self-cancellations
        if (!adminAllowed && isPaidOrConfirmed) {
            const freeDays = Math.max(0, Number(settings.freeCancellationDays ?? 7));
            const nowMs = Date.now();
            const arrivalMs = new Date(booking.arrivalDate).getTime();
            const daysUntilArrival = (arrivalMs - nowMs) / 86400000;
            if (daysUntilArrival < freeDays) {
                throw new validation_error_1.default(`Free cancellation is available up to ${freeDays} days before arrival. Bookings within ${freeDays} days of check-in are non-refundable — please contact StayLux Admin for emergency assistance.`);
            }
            const bankName = String(refundBankDetails?.bankName || "").trim();
            const accountName = String(refundBankDetails?.accountName || "").trim();
            const accountNumber = String(refundBankDetails?.accountNumber || "").trim();
            if (!bankName || !accountName || !accountNumber) {
                throw new validation_error_1.default("Please provide your Bank Name, Account Holder Name, and Account Number so StayLux Admin can process your bank refund.");
            }
            booking.refundBankDetails = {
                bankName: bankName.slice(0, 120),
                branchName: String(refundBankDetails?.branchName || "").trim().slice(0, 120),
                accountName: accountName.slice(0, 120),
                accountNumber: accountNumber.slice(0, 64),
            };
        }
        booking.status = "Canceled";
        booking.adminConfirmed = false;
        booking.payoutStatus = "Voided";
        booking.canceledBy = adminAllowed ? "admin" : "guest";
        booking.cancellationReason = String(reason || "").slice(0, 500);
        if (isPaidOrConfirmed && booking.refundStatus !== "Refunded") {
            booking.refundStatus = "Refund_Pending";
            booking.refundAmount = Number(booking.finalAmount || booking.payment || 0);
        }
        // Release promo redemption count if an unpaid hold is canceled before payment
        if (!isPaidOrConfirmed && booking.promoCode) {
            Offer_1.default.updateOne({ code: booking.promoCode, usedCount: { $gt: 0 } }, { $inc: { usedCount: -1 } }).catch(() => { });
        }
        (0, booking_helpers_1.syncCommissionStatusForBooking)(booking);
        await booking.save();
        const hotelObj = booking.hotelId;
        const adminChannels = await (0, booking_helpers_1.getAdminContactChannels)();
        // 1. Email Guest confirming cancellation (+ refund status if paid)
        (0, booking_helpers_1.sendBookingEmail)({
            to: booking.email,
            subject: `StayLux Booking Canceled (${booking.bookingRef || booking._id})`,
            heading: booking.refundStatus === "Refund_Pending"
                ? "Reservation Canceled — Bank Refund Queued"
                : "Reservation Canceled",
            bookingRef: booking.bookingRef || String(booking._id),
            hotelName: hotelObj?.name || "StayLux Property",
            roomName: booking.roomName || booking.roomType,
            roomsCount: booking.roomsCount || 1,
            arrivalDate: new Date(booking.arrivalDate),
            departureDate: new Date(booking.departureDate),
            totalPrice: booking.finalAmount || booking.payment,
            statusLabel: booking.refundStatus === "Refund_Pending"
                ? "Canceled — Full Bank Refund Pending Admin Processing"
                : `Canceled (by ${booking.canceledBy})`,
            extraNote: booking.refundStatus === "Refund_Pending"
                ? `Your full refund of $${booking.refundAmount} USD will be transferred to your provided bank account within 3–5 business days.`
                : booking.cancellationReason
                    ? `Reason: ${booking.cancellationReason}`
                    : undefined,
        }).catch((err) => logger_1.default.warn("Guest cancellation email skipped:", err?.message ?? err));
        // 2. Automatically inform the Hotel Partner (zero guest contact info leaked!)
        if (hotelObj?.contactEmail) {
            (0, booking_helpers_1.sendBookingEmail)({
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
                extraNote: `Guest: ${booking.firstName} ${booking.lastName}. Your ${booking.roomsCount || 1} room(s) have been automatically released back into StayLux availability.${booking.cancellationReason ? ` Reason: ${booking.cancellationReason}` : ""}`,
            }).catch((err) => logger_1.default.warn("Hotel partner cancellation email skipped:", err?.message ?? err));
        }
        // 3. If paid refund is pending, alert StayLux Admin immediately
        if (booking.refundStatus === "Refund_Pending") {
            (0, booking_helpers_1.sendBookingEmail)({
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
            }).catch(() => { });
        }
        res.status(200).json({
            message: booking.refundStatus === "Refund_Pending"
                ? "Booking canceled, rooms released, hotel notified, and your bank refund request has been sent to StayLux Admin."
                : "Booking canceled and held rooms released immediately.",
            booking,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.cancelBooking = cancelBooking;
const getAllBookings = async (_req, res, next) => {
    try {
        await (0, booking_helpers_1.syncBookingLifecycleStatuses)({});
        const bookings = await Booking_1.default.find()
            .populate({ path: "hotelId", model: "Hotel" })
            .sort({ createdAt: -1 });
        res.status(200).json({ bookings });
    }
    catch (error) {
        next(error);
    }
};
exports.getAllBookings = getAllBookings;
const updateBookingStatusAdmin = async (req, res, next) => {
    try {
        const { id } = req.params;
        const { status, paymentStatus, adminConfirmed } = req.body;
        const booking = await Booking_1.default.findById(id).populate({
            path: "hotelId",
            model: "Hotel",
        });
        if (!booking) {
            throw new not_found_error_1.default("Booking not found");
        }
        const wasConfirmed = booking.adminConfirmed === true || booking.status === "Confirmed";
        const wasCanceled = ["Canceled", "No_Show", "Expired"].includes(booking.status);
        if (status) {
            if (!booking_helpers_1.VALID_BOOKING_STATUSES.includes(status)) {
                throw new validation_error_1.default("Invalid booking status");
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
            if (!booking_helpers_1.VALID_PAYMENT_STATUSES.includes(paymentStatus)) {
                throw new validation_error_1.default("Invalid payment status");
            }
            booking.paymentStatus = paymentStatus;
        }
        const adminUserId = req?.auth?.userId || null;
        const effectiveStatus = status || booking.status;
        const isInactiveTarget = ["Canceled", "No_Show", "Expired"].includes(effectiveStatus);
        const isNowConfirming = !isInactiveTarget &&
            (adminConfirmed === true ||
                status === "Confirmed" ||
                (paymentStatus === "Paid" && !wasConfirmed));
        // If Admin explicitly restores a previously canceled/expired booking into an active status, verify room availability first
        if (wasCanceled && !isInactiveTarget && booking.hotelId) {
            const normalizedHotel = (0, Hotel_1.normalizeHotelDoc)(booking.hotelId, {
                includePrivateContact: true,
            });
            const matchedRoom = (0, availability_1.findMatchingRoomType)(normalizedHotel.roomTypes || [], booking.roomKey || booking.roomType);
            if (matchedRoom) {
                await (0, availability_1.assertRoomAvailability)({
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
            booking.status =
                status && ["Checked_In", "Completed", "Ongoing"].includes(status)
                    ? status
                    : "Confirmed";
            booking.paymentStatus = "Paid";
            booking.adminConfirmed = true;
            booking.adminConfirmedAt = booking.adminConfirmedAt || new Date();
            booking.adminConfirmedBy = adminUserId;
            booking.confirmedAt = booking.confirmedAt || new Date();
            const settings = await (0, PlatformSettings_1.getCachedPlatformSettings)();
            const confirmedFinalAmt = (0, booking_helpers_1.parseMoney)(booking.finalAmount ?? booking.payment);
            const confirmedNetAmt = (0, booking_helpers_1.parseMoney)(booking.hotelNetAmount);
            if (confirmedFinalAmt <= 0 || confirmedNetAmt <= 0) {
                // Never schedule or mark a $0 booking as Payable or Overdue
                booking.payoutStatus = "Voided";
                booking.payoutDueDate = null;
            }
            else if (!booking.payoutReleaseDate ||
                booking.payoutStatus === "Pending_Payment" ||
                booking.payoutStatus === "Voided") {
                const schedule = (0, booking_helpers_1.computePayoutSchedule)(new Date(booking.arrivalDate), settings, booking.adminConfirmedAt || new Date());
                booking.payoutReleaseDate = schedule.payoutReleaseDate;
                booking.payoutDueDate = schedule.payoutDueDate;
                if (booking.payoutStatus !== "Paid_To_Hotel") {
                    booking.payoutStatus = schedule.initialPayoutStatus;
                }
            }
        }
        else if (adminConfirmed === false ||
            status === "Pending_Payment" ||
            paymentStatus === "Awaiting_Bank_Transfer" ||
            isInactiveTarget) {
            booking.adminConfirmed = false;
            booking.adminConfirmedAt = null;
            booking.adminConfirmedBy = null;
            if (booking.payoutStatus !== "Paid_To_Hotel") {
                booking.payoutStatus = isInactiveTarget ? "Voided" : "Pending_Payment";
            }
            if (status === "Canceled" &&
                wasConfirmed &&
                booking.refundStatus === "None") {
                booking.refundStatus = "Refund_Pending";
                booking.refundAmount = Number(booking.finalAmount || booking.payment || 0);
            }
        }
        (0, booking_helpers_1.syncCommissionStatusForBooking)(booking);
        await booking.save();
        const hotelObj = booking.hotelId;
        const guestConfirmationWhatsappUrl = (0, booking_helpers_1.buildAdminGuestConfirmationWhatsAppLink)({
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
            const adminChannels = await (0, booking_helpers_1.getAdminContactChannels)();
            const supportWaUrl = adminChannels.adminWhatsappDigits
                ? `https://wa.me/${adminChannels.adminWhatsappDigits}?text=${encodeURIComponent(`Hello StayLux Support! Question regarding my confirmed booking ${booking.bookingRef}.`)}`
                : "";
            (0, booking_helpers_1.sendBookingEmail)({
                to: booking.email,
                subject: `Confirmed! StayLux Booking Voucher (${booking.bookingRef}) — ${hotelObj?.name || "Your Stay"}`,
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
                extraNote: "Your StayLux loyalty points have been credited! You may print your official reservation voucher anytime from My Account -> My Bookings.",
            }).catch((err) => logger_1.default.warn("Guest confirmed email skipped:", err?.message ?? err));
            // Notify Hotel Partner with Net Payout (strictly zero guest contact details!)
            if (hotelObj?.contactEmail) {
                (0, booking_helpers_1.sendBookingEmail)({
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
                    extraNote: `Gross: $${booking.finalAmount} USD • Website Commission (${booking.commissionRate}%): -$${booking.commissionAmount} USD • Your Net Payout: $${booking.hotelNetAmount} USD. Scheduled Payout Due Date: ${booking.payoutDueDate
                        ? new Date(booking.payoutDueDate).toDateString()
                        : "Per StayLux schedule"}.`,
                }).catch((err) => logger_1.default.warn("Hotel partner confirmed alert email skipped:", err?.message ?? err));
            }
        }
        // Inform Hotel Partner automatically if Admin cancels a previously active booking
        if (["Canceled", "No_Show"].includes(booking.status) &&
            !wasCanceled &&
            hotelObj?.contactEmail) {
            (0, booking_helpers_1.sendBookingEmail)({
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
            }).catch(() => { });
        }
        res.status(200).json({
            message: isNowConfirming
                ? "Payment verified, booking confirmed, and official confirmation email sent!"
                : "Booking updated",
            booking,
            guestConfirmationWhatsappUrl,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.updateBookingStatusAdmin = updateBookingStatusAdmin;
const markBookingRefundedAdmin = async (req, res, next) => {
    try {
        const { id } = req.params;
        const refundReference = String(req.body?.refundReference || `REF-${Date.now()}`).trim().slice(0, 120);
        const booking = await Booking_1.default.findById(id).populate({
            path: "hotelId",
            model: "Hotel",
            select: "name location",
        });
        if (!booking) {
            throw new not_found_error_1.default("Booking not found");
        }
        booking.refundStatus = "Refunded";
        booking.paymentStatus = "Refunded";
        booking.refundReference = refundReference;
        booking.refundedAt = new Date();
        booking.adminConfirmed = false;
        booking.payoutStatus = "Voided";
        if (!booking.refundAmount) {
            booking.refundAmount = Number(booking.finalAmount || booking.payment || 0);
        }
        await booking.save();
        (0, booking_helpers_1.sendBookingEmail)({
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
            extraNote: "The bank refund has been transferred to your provided bank account. Please allow 1–2 business days for your bank to post the funds.",
        }).catch((err) => logger_1.default.warn("Guest refund email skipped:", err?.message ?? err));
        res.status(200).json({
            message: `Refund marked complete (Ref: ${refundReference}) and guest notified`,
            booking,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.markBookingRefundedAdmin = markBookingRefundedAdmin;
const deleteBookingAdmin = async (req, res, next) => {
    try {
        const { id } = req.params;
        const deleted = await Booking_1.default.findByIdAndDelete(id);
        if (!deleted) {
            throw new not_found_error_1.default("Reservation not found");
        }
        if (deleted.promoCode &&
            !deleted.adminConfirmed &&
            deleted.paymentStatus !== "Paid") {
            Offer_1.default.updateOne({ code: deleted.promoCode, usedCount: { $gt: 0 } }, { $inc: { usedCount: -1 } }).catch(() => { });
        }
        res.status(200).json({
            message: `Reservation ${deleted.bookingRef || id} permanently deleted`,
            bookingId: String(deleted._id),
        });
    }
    catch (error) {
        next(error);
    }
};
exports.deleteBookingAdmin = deleteBookingAdmin;
