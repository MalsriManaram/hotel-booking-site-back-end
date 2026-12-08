"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.updateAdminAiSettings = exports.getAdminAiSettings = exports.settleHotelDueCommissions = exports.settleSingleBookingCommission = exports.updateHotelCommissionRate = exports.updateAdminBankAndPayoutSettings = exports.updatePlatformCommissionSettings = exports.getAdminFinanceSummary = exports.replyPartnerPayoutMessageAdmin = exports.sendPartnerPayoutReminder = exports.getPartnerFinanceSummary = exports.getPublicBankDetails = void 0;
const Booking_1 = __importDefault(require("../infrastructure/schemas/Booking"));
const Hotel_1 = __importDefault(require("../infrastructure/schemas/Hotel"));
const PartnerProfile_1 = __importDefault(require("../infrastructure/schemas/PartnerProfile"));
const PlatformSettings_1 = require("../infrastructure/schemas/PlatformSettings");
const gemini_1 = require("./gemini");
const booking_helpers_1 = require("./booking-helpers");
const not_found_error_1 = __importDefault(require("../domain/errors/not-found-error"));
const validation_error_1 = __importDefault(require("../domain/errors/validation-error"));
const forbidden_error_1 = __importDefault(require("../domain/errors/forbidden-error"));
function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
}
function getBookingFinancials(b, fallbackRate) {
    const finalAmt = (0, booking_helpers_1.parseMoney)(b.finalAmount ?? b.payment);
    const rate = b.commissionRate !== undefined && b.commissionRate !== null
        ? Number(b.commissionRate)
        : fallbackRate;
    const commAmt = finalAmt <= 0
        ? 0
        : b.commissionAmount !== undefined &&
            b.commissionAmount !== null &&
            Number(b.commissionAmount) > 0
            ? round2(Number(b.commissionAmount))
            : round2((finalAmt * rate) / 100);
    const netAmt = finalAmt <= 0
        ? 0
        : b.hotelNetAmount !== undefined &&
            b.hotelNetAmount !== null &&
            Number(b.hotelNetAmount) > 0
            ? round2(Number(b.hotelNetAmount))
            : round2(Math.max(0, finalAmt - commAmt));
    const isCanceledOrRefunded = ["Canceled", "No_Show", "Expired"].includes(b.status) ||
        ["Refund_Pending", "Refunded"].includes(b.refundStatus) ||
        b.paymentStatus === "Refunded";
    const isPaid = b.paymentStatus === "Paid" || b.adminConfirmed === true;
    let payoutStatus = b.payoutStatus || "";
    // Enforce strict financial invariants on read:
    // 1) Never allow Canceled/Expired/Refunded or $0 bookings to show Payable/Overdue/Pending_Payment
    // 2) Never allow unpaid active bookings to show Escrow_Held/Payable/Overdue
    if (payoutStatus !== "Paid_To_Hotel") {
        if (isCanceledOrRefunded || finalAmt <= 0 || netAmt <= 0) {
            payoutStatus = "Voided";
        }
        else if (!isPaid) {
            payoutStatus = "Pending_Payment";
        }
        else if (!payoutStatus || payoutStatus === "Pending_Payment") {
            payoutStatus =
                b.commissionStatus === "Paid" ? "Paid_To_Hotel" : "Payable";
        }
    }
    return { finalAmt, rate, commAmt, netAmt, payoutStatus };
}
const getPublicBankDetails = async (_req, res, next) => {
    try {
        const [settings, adminChannels] = await Promise.all([
            (0, PlatformSettings_1.getCachedPlatformSettings)(),
            (0, booking_helpers_1.getAdminContactChannels)(),
        ]);
        res.status(200).json({
            bankDetails: settings.bankDetails,
            paymentHoldHours: settings.paymentHoldHours,
            freeCancellationDays: settings.freeCancellationDays,
            payoutReleaseRule: settings.payoutReleaseRule,
            payoutCycleHours: settings.payoutCycleHours,
            payoutGraceDays: settings.payoutGraceDays,
            adminWhatsappDigits: adminChannels.adminWhatsappDigits,
            adminSupportEmail: adminChannels.adminEmail,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.getPublicBankDetails = getPublicBankDetails;
const getPartnerFinanceSummary = async (req, res, next) => {
    try {
        const userId = req?.auth?.userId;
        const [settings, hotels, partnerProfile, adminChannels] = await Promise.all([
            (0, PlatformSettings_1.getCachedPlatformSettings)(),
            Hotel_1.default.find({ ownerId: userId }).sort({ createdAt: -1 }),
            PartnerProfile_1.default.findOne({ userId }).lean(),
            (0, booking_helpers_1.getAdminContactChannels)(),
        ]);
        const profileBank = partnerProfile?.payoutBankDetails || {};
        const defaultRate = Number(settings.defaultCommissionRate ?? 10);
        const hotelIds = hotels.map((h) => h._id);
        if (hotelIds.length > 0) {
            await (0, booking_helpers_1.syncBookingLifecycleStatuses)({ hotelId: { $in: hotelIds } });
        }
        const bookings = hotelIds.length > 0
            ? await Booking_1.default.find({ hotelId: { $in: hotelIds } })
                .populate({
                path: "hotelId",
                model: "Hotel",
                select: "name location commissionRate payoutBankDetails",
            })
                .sort({ createdAt: -1 })
            : [];
        let grossRevenue = 0;
        let netHotelEarnings = 0;
        let totalCommissionDeducted = 0;
        let payoutEscrowHeld = 0;
        let payoutPayable = 0;
        let payoutOverdue = 0;
        let payoutPaidToHotel = 0;
        let payoutVoided = 0;
        const byHotel = new Map();
        for (const h of hotels) {
            byHotel.set(String(h._id), {
                hotelId: String(h._id),
                hotelName: h.name,
                location: h.location,
                effectiveCommissionRate: h.commissionRate !== null && h.commissionRate !== undefined
                    ? Number(h.commissionRate)
                    : defaultRate,
                isCustomRate: h.commissionRate !== null && h.commissionRate !== undefined,
                payoutBankDetails: h.payoutBankDetails?.accountNumber
                    ? h.payoutBankDetails
                    : profileBank,
                bookingsCount: 0,
                grossRevenue: 0,
                commissionDeducted: 0,
                netEarnings: 0,
                payoutEscrowHeld: 0,
                payoutPayable: 0,
                payoutOverdue: 0,
                payoutPaid: 0,
            });
        }
        const ledger = bookings.map((b) => {
            const hId = String(b.hotelId?._id || b.hotelId);
            const { finalAmt, rate, commAmt, netAmt, payoutStatus } = getBookingFinancials(b, defaultRate);
            const row = byHotel.get(hId);
            const isPaidValid = (b.paymentStatus === "Paid" || b.adminConfirmed) &&
                !["Canceled", "No_Show", "Expired"].includes(b.status);
            if (isPaidValid) {
                grossRevenue += finalAmt;
                totalCommissionDeducted += commAmt;
                netHotelEarnings += netAmt;
                if (row) {
                    row.bookingsCount += 1;
                    row.grossRevenue = round2(row.grossRevenue + finalAmt);
                    row.commissionDeducted = round2(row.commissionDeducted + commAmt);
                    row.netEarnings = round2(row.netEarnings + netAmt);
                }
            }
            if (payoutStatus === "Escrow_Held") {
                payoutEscrowHeld += netAmt;
                if (row)
                    row.payoutEscrowHeld = round2(row.payoutEscrowHeld + netAmt);
            }
            else if (payoutStatus === "Payable") {
                payoutPayable += netAmt;
                if (row)
                    row.payoutPayable = round2(row.payoutPayable + netAmt);
            }
            else if (payoutStatus === "Overdue") {
                payoutOverdue += netAmt;
                if (row)
                    row.payoutOverdue = round2(row.payoutOverdue + netAmt);
            }
            else if (payoutStatus === "Paid_To_Hotel") {
                payoutPaidToHotel += netAmt;
                if (row)
                    row.payoutPaid = round2(row.payoutPaid + netAmt);
            }
            else if (payoutStatus === "Voided") {
                payoutVoided += netAmt;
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
                finalAmount: finalAmt,
                commissionRate: rate,
                commissionAmount: commAmt,
                hotelNetAmount: netAmt,
                payoutStatus,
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
                createdAt: b.createdAt,
            };
        });
        res.status(200).json({
            defaultCommissionRate: defaultRate,
            payoutPolicy: {
                freeCancellationDays: settings.freeCancellationDays,
                payoutReleaseRule: settings.payoutReleaseRule,
                payoutCycleHours: settings.payoutCycleHours,
                payoutGraceDays: settings.payoutGraceDays,
            },
            adminContact: {
                whatsappDigits: adminChannels.adminWhatsappDigits,
                email: adminChannels.adminEmail,
            },
            totals: {
                grossRevenue: round2(grossRevenue),
                totalCommissionDeducted: round2(totalCommissionDeducted),
                netHotelEarnings: round2(netHotelEarnings),
                payoutEscrowHeld: round2(payoutEscrowHeld),
                payoutPayable: round2(payoutPayable),
                payoutOverdue: round2(payoutOverdue),
                payoutPaidToHotel: round2(payoutPaidToHotel),
                payoutVoided: round2(payoutVoided),
            },
            hotels: Array.from(byHotel.values()),
            ledger: ledger.filter((_, idx) => !bookings[idx]?.hiddenByPartner),
        });
    }
    catch (error) {
        next(error);
    }
};
exports.getPartnerFinanceSummary = getPartnerFinanceSummary;
const sendPartnerPayoutReminder = async (req, res, next) => {
    try {
        const { id } = req.params;
        const userId = req?.auth?.userId;
        const note = String(req.body?.note || "").trim().slice(0, 500);
        const booking = await Booking_1.default.findById(id).populate({
            path: "hotelId",
            model: "Hotel",
            select: "name ownerId payoutBankDetails",
        });
        if (!booking) {
            throw new not_found_error_1.default("Booking not found");
        }
        if (!booking.hotelId || booking.hotelId.ownerId !== userId) {
            throw new forbidden_error_1.default("You can only send payout reminders for your own properties");
        }
        if (!["Escrow_Held", "Payable", "Overdue"].includes(booking.payoutStatus)) {
            throw new validation_error_1.default("Messages about pending/late payouts can only be sent before a payout is marked Paid.");
        }
        if ((0, booking_helpers_1.parseMoney)(booking.hotelNetAmount) <= 0 ||
            (0, booking_helpers_1.parseMoney)(booking.finalAmount ?? booking.payment) <= 0) {
            throw new validation_error_1.default("Zero-amount bookings do not have a payable hotel payout.");
        }
        // Light anti-spam throttle (1 minute) while allowing real partner-admin communication
        if (booking.lastPayoutReminderAt &&
            Date.now() - new Date(booking.lastPayoutReminderAt).getTime() < 60000) {
            throw new validation_error_1.default("Please wait a moment before sending another message on this booking.");
        }
        const messageText = note ||
            `Requesting an update on ${booking.payoutStatus
                .toLowerCase()
                .replace(/_/g, " ")} net payout for booking ${booking.bookingRef}.`;
        booking.payoutReminderCount = (booking.payoutReminderCount || 0) + 1;
        booking.lastPayoutReminderAt = new Date();
        booking.payoutDisputeNote = messageText;
        if (!Array.isArray(booking.payoutMessages)) {
            booking.payoutMessages = [];
        }
        booking.payoutMessages.push({
            senderRole: "partner",
            senderName: booking.hotelId?.name || "Hotel Partner",
            message: messageText,
            createdAt: new Date(),
        });
        await booking.save();
        const adminChannels = await (0, booking_helpers_1.getAdminContactChannels)();
        (0, booking_helpers_1.sendBookingEmail)({
            to: adminChannels.adminEmail,
            subject: `[${booking.payoutStatus}] Hotel Partner Late-Payout Message #${booking.payoutReminderCount} — ${booking.bookingRef}`,
            heading: "Hotel Partner Payout Message / Escalation",
            bookingRef: booking.bookingRef || String(booking._id),
            hotelName: booking.hotelId?.name || "Partner Hotel",
            roomName: booking.roomName || booking.roomType,
            roomsCount: booking.roomsCount || 1,
            arrivalDate: new Date(booking.arrivalDate),
            departureDate: new Date(booking.departureDate),
            totalPrice: booking.hotelNetAmount || 0,
            priceLabel: "Net Payout Owed to Hotel",
            statusLabel: `${booking.payoutStatus} (Due: ${booking.payoutDueDate
                ? new Date(booking.payoutDueDate).toDateString()
                : "Immediately"})`,
            extraNote: messageText,
        }).catch(() => { });
        res.status(200).json({
            message: "Message sent to StayLux Admin and logged on this payout.",
            payoutReminderCount: booking.payoutReminderCount,
            lastPayoutReminderAt: booking.lastPayoutReminderAt,
            payoutMessages: booking.payoutMessages,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.sendPartnerPayoutReminder = sendPartnerPayoutReminder;
const replyPartnerPayoutMessageAdmin = async (req, res, next) => {
    try {
        const { id } = req.params;
        const message = String(req.body?.message || "").trim().slice(0, 800);
        if (!message) {
            throw new validation_error_1.default("Please enter a reply message for the hotel partner.");
        }
        const booking = await Booking_1.default.findById(id).populate({
            path: "hotelId",
            model: "Hotel",
            select: "name ownerId contactEmail",
        });
        if (!booking) {
            throw new not_found_error_1.default("Booking not found");
        }
        if (!Array.isArray(booking.payoutMessages)) {
            booking.payoutMessages = [];
        }
        booking.payoutMessages.push({
            senderRole: "admin",
            senderName: "StayLux Admin",
            message,
            createdAt: new Date(),
        });
        await booking.save();
        let recipientEmail = booking.hotelId?.contactEmail || "";
        if (!recipientEmail && booking.hotelId?.ownerId) {
            const profile = await PartnerProfile_1.default.findOne({
                userId: booking.hotelId.ownerId,
            })
                .select("contactEmail")
                .lean();
            recipientEmail = profile?.contactEmail || "";
        }
        if (recipientEmail) {
            (0, booking_helpers_1.sendBookingEmail)({
                to: recipientEmail,
                subject: `StayLux Admin Reply on Payout (${booking.bookingRef})`,
                heading: "StayLux Finance Admin Replied to Your Payout Inquiry",
                bookingRef: booking.bookingRef || String(booking._id),
                hotelName: booking.hotelId?.name || "Your Property",
                roomName: booking.roomName || booking.roomType,
                roomsCount: booking.roomsCount || 1,
                arrivalDate: new Date(booking.arrivalDate),
                departureDate: new Date(booking.departureDate),
                totalPrice: booking.hotelNetAmount || 0,
                priceLabel: "Hotel Net Payout",
                statusLabel: String(booking.payoutStatus || "Payable").replace(/_/g, " "),
                extraNote: `Admin Reply: ${message} — View the full conversation in your Partner Dashboard under Net Payouts or Reservations.`,
            }).catch(() => { });
        }
        res.status(200).json({
            message: "Reply sent to hotel partner.",
            payoutMessages: booking.payoutMessages,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.replyPartnerPayoutMessageAdmin = replyPartnerPayoutMessageAdmin;
const getAdminFinanceSummary = async (_req, res, next) => {
    try {
        await (0, booking_helpers_1.syncBookingLifecycleStatuses)({});
        const [settings, hotels, bookings, partnerProfiles] = await Promise.all([
            (0, PlatformSettings_1.getCachedPlatformSettings)(),
            Hotel_1.default.find().sort({ createdAt: -1 }),
            Booking_1.default.find()
                .populate({
                path: "hotelId",
                model: "Hotel",
                select: "name location ownerId commissionRate payoutBankDetails contactEmail",
            })
                .sort({ createdAt: -1 }),
            PartnerProfile_1.default.find({}, { userId: 1, payoutBankDetails: 1 }).lean(),
        ]);
        const profileBankByOwner = new Map(partnerProfiles.map((p) => [p.userId, p.payoutBankDetails || {}]));
        const defaultRate = Number(settings.defaultCommissionRate ?? 10);
        let grossCollected = 0;
        let platformCommissionRetained = 0;
        let payoutEscrowHeld = 0;
        let payoutPayable = 0;
        let payoutOverdue = 0;
        let payoutPaidToHotels = 0;
        let pendingRefundsTotal = 0;
        const byHotel = new Map();
        for (const h of hotels) {
            byHotel.set(String(h._id), {
                hotelId: String(h._id),
                hotelName: h.name,
                location: h.location,
                ownerId: h.ownerId || null,
                customCommissionRate: h.commissionRate ?? null,
                effectiveCommissionRate: h.commissionRate !== null && h.commissionRate !== undefined
                    ? Number(h.commissionRate)
                    : defaultRate,
                payoutBankDetails: h.payoutBankDetails?.accountNumber
                    ? h.payoutBankDetails
                    : (h.ownerId ? profileBankByOwner.get(h.ownerId) : null) || {},
                bookingsCount: 0,
                grossCollected: 0,
                commissionRetained: 0,
                payoutEscrowHeld: 0,
                payoutPayable: 0,
                payoutOverdue: 0,
                payoutPaid: 0,
            });
        }
        const ledger = bookings.map((b) => {
            const hId = String(b.hotelId?._id || b.hotelId);
            const { finalAmt, rate, commAmt, netAmt, payoutStatus } = getBookingFinancials(b, defaultRate);
            const row = byHotel.get(hId);
            const isPaidValid = (b.paymentStatus === "Paid" || b.adminConfirmed) &&
                !["Canceled", "No_Show", "Expired"].includes(b.status);
            if (isPaidValid) {
                grossCollected += finalAmt;
                platformCommissionRetained += commAmt;
                if (row) {
                    row.bookingsCount += 1;
                    row.grossCollected = round2(row.grossCollected + finalAmt);
                    row.commissionRetained = round2(row.commissionRetained + commAmt);
                }
            }
            if (b.refundStatus === "Refund_Pending") {
                pendingRefundsTotal += Number(b.refundAmount || finalAmt);
            }
            if (payoutStatus === "Escrow_Held") {
                payoutEscrowHeld += netAmt;
                if (row)
                    row.payoutEscrowHeld = round2(row.payoutEscrowHeld + netAmt);
            }
            else if (payoutStatus === "Payable") {
                payoutPayable += netAmt;
                if (row)
                    row.payoutPayable = round2(row.payoutPayable + netAmt);
            }
            else if (payoutStatus === "Overdue") {
                payoutOverdue += netAmt;
                if (row)
                    row.payoutOverdue = round2(row.payoutOverdue + netAmt);
            }
            else if (payoutStatus === "Paid_To_Hotel") {
                payoutPaidToHotels += netAmt;
                if (row)
                    row.payoutPaid = round2(row.payoutPaid + netAmt);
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
                payoutStatus,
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
                partnerPayoutBankDetails: row?.payoutBankDetails || {},
                refundStatus: b.refundStatus || "None",
                refundAmount: Number(b.refundAmount) || 0,
                createdAt: b.createdAt,
            };
        });
        res.status(200).json({
            defaultCommissionRate: defaultRate,
            bankDetails: settings.bankDetails,
            paymentHoldHours: settings.paymentHoldHours,
            freeCancellationDays: settings.freeCancellationDays,
            payoutReleaseRule: settings.payoutReleaseRule,
            payoutCycleHours: settings.payoutCycleHours,
            payoutGraceDays: settings.payoutGraceDays,
            totals: {
                grossCollected: round2(grossCollected),
                platformCommissionRetained: round2(platformCommissionRetained),
                payoutEscrowHeld: round2(payoutEscrowHeld),
                payoutPayable: round2(payoutPayable),
                payoutOverdue: round2(payoutOverdue),
                payoutPaidToHotels: round2(payoutPaidToHotels),
                pendingRefundsTotal: round2(pendingRefundsTotal),
            },
            hotels: Array.from(byHotel.values()),
            ledger: ledger.slice(0, 120),
        });
    }
    catch (error) {
        next(error);
    }
};
exports.getAdminFinanceSummary = getAdminFinanceSummary;
const updatePlatformCommissionSettings = async (req, res, next) => {
    try {
        const rate = Number(req.body?.defaultCommissionRate);
        if (!Number.isFinite(rate) || rate < 0 || rate > 50) {
            throw new validation_error_1.default("Default commission rate must be between 0% and 50%");
        }
        const settings = await (0, PlatformSettings_1.getPlatformSettings)();
        settings.defaultCommissionRate = round2(rate);
        settings.updatedBy = req?.auth?.userId || null;
        await settings.save();
        (0, PlatformSettings_1.invalidatePlatformSettingsCache)();
        res.status(200).json({
            message: `Platform default commission updated to ${settings.defaultCommissionRate}%`,
            settings,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.updatePlatformCommissionSettings = updatePlatformCommissionSettings;
const updateAdminBankAndPayoutSettings = async (req, res, next) => {
    try {
        const settings = await (0, PlatformSettings_1.getPlatformSettings)();
        const { bankDetails, paymentHoldHours, freeCancellationDays, payoutReleaseRule, payoutCycleHours, payoutGraceDays, } = req.body || {};
        if (bankDetails && typeof bankDetails === "object") {
            settings.bankDetails = {
                bankName: String(bankDetails.bankName || "").trim().slice(0, 120),
                branchName: String(bankDetails.branchName || "").trim().slice(0, 120),
                accountName: String(bankDetails.accountName || "").trim().slice(0, 120),
                accountNumber: String(bankDetails.accountNumber || "").trim().slice(0, 64),
                swiftCode: String(bankDetails.swiftCode || "").trim().slice(0, 32),
                instructions: String(bankDetails.instructions || "").trim().slice(0, 800),
            };
        }
        if (paymentHoldHours !== undefined) {
            const h = Number(paymentHoldHours);
            if (!Number.isFinite(h) || h < 1 || h > 168) {
                throw new validation_error_1.default("paymentHoldHours must be between 1 and 168");
            }
            settings.paymentHoldHours = Math.floor(h);
        }
        if (freeCancellationDays !== undefined) {
            const d = Number(freeCancellationDays);
            if (!Number.isFinite(d) || d < 0 || d > 60) {
                throw new validation_error_1.default("freeCancellationDays must be between 0 and 60");
            }
            settings.freeCancellationDays = Math.floor(d);
        }
        if (payoutReleaseRule !== undefined) {
            if (!["within_24h", "after_cancel_cutoff", "after_checkin"].includes(payoutReleaseRule)) {
                throw new validation_error_1.default("payoutReleaseRule must be within_24h, after_cancel_cutoff, or after_checkin");
            }
            settings.payoutReleaseRule = payoutReleaseRule;
        }
        if (payoutCycleHours !== undefined) {
            const ch = Number(payoutCycleHours);
            if (!Number.isFinite(ch) || ch < 1 || ch > 720) {
                throw new validation_error_1.default("payoutCycleHours must be between 1 and 720");
            }
            settings.payoutCycleHours = Math.floor(ch);
        }
        if (payoutGraceDays !== undefined) {
            const g = Number(payoutGraceDays);
            if (!Number.isFinite(g) || g < 1 || g > 30) {
                throw new validation_error_1.default("payoutGraceDays must be between 1 and 30");
            }
            settings.payoutGraceDays = Math.floor(g);
        }
        settings.updatedBy = req?.auth?.userId || null;
        await settings.save();
        (0, PlatformSettings_1.invalidatePlatformSettingsCache)();
        res.status(200).json({
            message: "Bank transfer & payout schedule settings saved",
            bankDetails: settings.bankDetails,
            paymentHoldHours: settings.paymentHoldHours,
            freeCancellationDays: settings.freeCancellationDays,
            payoutReleaseRule: settings.payoutReleaseRule,
            payoutCycleHours: settings.payoutCycleHours,
            payoutGraceDays: settings.payoutGraceDays,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.updateAdminBankAndPayoutSettings = updateAdminBankAndPayoutSettings;
const updateHotelCommissionRate = async (req, res, next) => {
    try {
        const { hotelId } = req.params;
        const raw = req.body?.commissionRate;
        const hotel = await Hotel_1.default.findById(hotelId);
        if (!hotel) {
            throw new not_found_error_1.default("Hotel not found");
        }
        if (raw === null || raw === "" || raw === undefined) {
            hotel.commissionRate = null;
        }
        else {
            const rate = Number(raw);
            if (!Number.isFinite(rate) || rate < 0 || rate > 50) {
                throw new validation_error_1.default("Hotel commission rate must be between 0% and 50%");
            }
            hotel.commissionRate = round2(rate);
        }
        await hotel.save();
        res.status(200).json({
            message: hotel.commissionRate === null
                ? `${hotel.name} reset to platform default commission rate`
                : `${hotel.name} commission rate set to ${hotel.commissionRate}%`,
            hotelId: hotel._id,
            commissionRate: hotel.commissionRate,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.updateHotelCommissionRate = updateHotelCommissionRate;
const settleSingleBookingCommission = async (req, res, next) => {
    try {
        const { id } = req.params;
        const payoutStatus = req.body?.payoutStatus ||
            (req.body?.commissionStatus === "Paid" ? "Paid_To_Hotel" : "Paid_To_Hotel");
        const payoutReference = String(req.body?.payoutReference ||
            req.body?.settlementReference ||
            `PAYOUT-${Date.now()}`)
            .trim()
            .slice(0, 120);
        const payoutProofImage = String(req.body?.payoutProofImage || "").trim();
        const payoutProofNote = String(req.body?.payoutProofNote || "")
            .trim()
            .slice(0, 400);
        if (!["Escrow_Held", "Payable", "Overdue", "Paid_To_Hotel", "Voided"].includes(payoutStatus)) {
            throw new validation_error_1.default("Invalid payoutStatus");
        }
        if (payoutProofImage &&
            !/^(?:https?:\/\/|data:image\/(?:png|jpe?g|webp|gif|avif);base64,)/i.test(payoutProofImage)) {
            throw new validation_error_1.default("Invalid payout proof image format");
        }
        const booking = await Booking_1.default.findById(id).populate({
            path: "hotelId",
            model: "Hotel",
            select: "name ownerId contactEmail",
        });
        if (!booking) {
            throw new not_found_error_1.default("Booking not found");
        }
        const netAmt = (0, booking_helpers_1.parseMoney)(booking.hotelNetAmount);
        const finalAmt = (0, booking_helpers_1.parseMoney)(booking.finalAmount ?? booking.payment);
        if (payoutStatus === "Paid_To_Hotel") {
            if (netAmt <= 0 || finalAmt <= 0) {
                throw new validation_error_1.default("Cannot mark a $0 booking as paid to hotel.");
            }
            if (["Canceled", "No_Show", "Expired"].includes(booking.status) ||
                ["Refund_Pending", "Refunded"].includes(booking.refundStatus)) {
                throw new validation_error_1.default("Cannot send a hotel payout for a canceled or refunded reservation.");
            }
            if (booking.paymentStatus !== "Paid" && !booking.adminConfirmed) {
                throw new validation_error_1.default("Verify the guest's bank transfer before settling the hotel partner payout.");
            }
            if (!payoutProofImage && !booking.payoutProofImage) {
                throw new validation_error_1.default("Please attach the bank transfer payout proof slip for the hotel partner.");
            }
        }
        booking.payoutStatus = payoutStatus;
        if (payoutStatus === "Paid_To_Hotel") {
            booking.payoutPaidAt = new Date();
            booking.payoutReference = payoutReference;
            if (payoutProofImage) {
                booking.payoutProofImage = payoutProofImage;
            }
            if (payoutProofNote) {
                booking.payoutProofNote = payoutProofNote;
            }
            booking.commissionStatus = "Paid";
            booking.commissionPaidAt = new Date();
            booking.settlementReference = payoutReference;
        }
        else {
            booking.payoutPaidAt = null;
            booking.payoutReference = "";
            booking.payoutProofImage = "";
            booking.payoutProofNote = "";
        }
        await booking.save();
        if (payoutStatus === "Paid_To_Hotel") {
            let partnerEmail = booking.hotelId?.contactEmail || "";
            if (!partnerEmail && booking.hotelId?.ownerId) {
                const profile = await PartnerProfile_1.default.findOne({
                    userId: booking.hotelId.ownerId,
                })
                    .select("contactEmail")
                    .lean();
                partnerEmail = profile?.contactEmail || "";
            }
            if (partnerEmail) {
                (0, booking_helpers_1.sendBookingEmail)({
                    to: partnerEmail,
                    subject: `Net Payout Confirmed & Proof Uploaded (${booking.bookingRef}) — $${booking.hotelNetAmount} USD`,
                    heading: "StayLux Net Hotel Payout Confirmed",
                    bookingRef: booking.bookingRef || String(booking._id),
                    hotelName: booking.hotelId?.name || "Your Property",
                    roomName: booking.roomName || booking.roomType,
                    roomsCount: booking.roomsCount || 1,
                    arrivalDate: new Date(booking.arrivalDate),
                    departureDate: new Date(booking.departureDate),
                    totalPrice: booking.hotelNetAmount || 0,
                    priceLabel: "Net Payout Transferred",
                    statusLabel: `Paid to Hotel (Transfer Ref: ${payoutReference})`,
                    extraNote: `Gross: $${booking.finalAmount} USD • Website Commission (${booking.commissionRate}%): -$${booking.commissionAmount} USD • Transferred Net: $${booking.hotelNetAmount} USD.${payoutProofNote ? ` Note: ${payoutProofNote}.` : ""} You can inspect the uploaded bank transfer proof slip anytime in your StayLux Partner Dashboard (Reservations or Net Payouts).`,
                }).catch(() => { });
            }
        }
        res.status(200).json({
            message: payoutStatus === "Paid_To_Hotel"
                ? "Partner payout confirmed with proof slip and automated email sent to hotel partner!"
                : `Hotel payout marked as ${payoutStatus.replace(/_/g, " ")}`,
            booking,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.settleSingleBookingCommission = settleSingleBookingCommission;
const settleHotelDueCommissions = async (req, res, next) => {
    try {
        const { hotelId } = req.params;
        const payoutReference = String(req.body?.payoutReference ||
            req.body?.settlementReference ||
            `PAYOUT-${Date.now()}`)
            .trim()
            .slice(0, 120);
        const payoutProofImage = String(req.body?.payoutProofImage || "").trim();
        const payoutProofNote = String(req.body?.payoutProofNote || "")
            .trim()
            .slice(0, 400);
        if (payoutProofImage &&
            !/^(?:https?:\/\/|data:image\/(?:png|jpe?g|webp|gif|avif);base64,)/i.test(payoutProofImage)) {
            throw new validation_error_1.default("Invalid payout proof image format");
        }
        const hotel = await Hotel_1.default.findById(hotelId);
        if (!hotel) {
            throw new not_found_error_1.default("Hotel not found");
        }
        await (0, booking_helpers_1.syncBookingLifecycleStatuses)({ hotelId });
        const dueBookings = await Booking_1.default.find({
            hotelId,
            status: { $nin: ["Canceled", "No_Show", "Expired"] },
            refundStatus: { $nin: ["Refund_Pending", "Refunded"] },
            hotelNetAmount: { $gt: 0 },
            finalAmount: { $gt: 0 },
            payoutStatus: { $in: ["Payable", "Overdue"] },
        })
            .select("_id hotelNetAmount bookingRef")
            .lean();
        if (dueBookings.length === 0) {
            throw new validation_error_1.default(`No payable or overdue non-zero net payouts found for ${hotel.name}.`);
        }
        const updateFields = {
            payoutStatus: "Paid_To_Hotel",
            payoutPaidAt: new Date(),
            payoutReference,
            commissionStatus: "Paid",
            commissionPaidAt: new Date(),
            settlementReference: payoutReference,
        };
        if (payoutProofImage) {
            updateFields.payoutProofImage = payoutProofImage;
        }
        if (payoutProofNote) {
            updateFields.payoutProofNote = payoutProofNote;
        }
        const result = await Booking_1.default.updateMany({ _id: { $in: dueBookings.map((b) => b._id) } }, { $set: updateFields });
        const totalTransferred = round2(dueBookings.reduce((sum, b) => sum + (0, booking_helpers_1.parseMoney)(b.hotelNetAmount), 0));
        let partnerEmail = hotel.contactEmail || "";
        if (!partnerEmail && hotel.ownerId) {
            const profile = await PartnerProfile_1.default.findOne({ userId: hotel.ownerId })
                .select("contactEmail")
                .lean();
            partnerEmail = profile?.contactEmail || "";
        }
        if (partnerEmail) {
            const refs = dueBookings
                .map((b) => b.bookingRef)
                .filter(Boolean)
                .slice(0, 6)
                .join(", ");
            (0, booking_helpers_1.sendBookingEmail)({
                to: partnerEmail,
                subject: `Batch Net Payout Confirmed (${result.modifiedCount} Booking${result.modifiedCount > 1 ? "s" : ""}) — $${totalTransferred} USD`,
                heading: "StayLux Batch Hotel Payout Confirmed",
                bookingRef: refs || payoutReference,
                hotelName: hotel.name,
                roomName: `${result.modifiedCount} Confirmed Booking(s)`,
                roomsCount: result.modifiedCount,
                arrivalDate: new Date(),
                departureDate: new Date(),
                totalPrice: totalTransferred,
                priceLabel: "Total Net Payout Transferred",
                statusLabel: `Paid to Hotel (Transfer Ref: ${payoutReference})`,
                extraNote: `StayLux Admin has confirmed your payout transfer of $${totalTransferred} USD across ${result.modifiedCount} booking(s).${payoutProofNote ? ` Note: ${payoutProofNote}.` : ""} View your payment proof slip anytime inside your StayLux Partner Dashboard.`,
            }).catch(() => { });
        }
        res.status(200).json({
            message: `Marked ${result.modifiedCount} payable/overdue hotel payout(s) as transferred for ${hotel.name}`,
            modifiedCount: result.modifiedCount,
            payoutReference,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.settleHotelDueCommissions = settleHotelDueCommissions;
const VALID_AI_MODES = ["auto", "minimal", "full", "off"];
const getAdminAiSettings = async (_req, res, next) => {
    try {
        const config = await (0, gemini_1.resolveEffectiveAiConfig)();
        res.status(200).json({
            aiMode: config.configuredMode,
            effectiveMode: config.effectiveMode,
            dailyAiCallLimit: config.dailyAiCallLimit,
            geminiKeyConfigured: (0, gemini_1.isGeminiConfigured)(),
            usage: config.usage,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.getAdminAiSettings = getAdminAiSettings;
const updateAdminAiSettings = async (req, res, next) => {
    try {
        const settings = await (0, PlatformSettings_1.getPlatformSettings)();
        if (req.body?.aiMode !== undefined) {
            const mode = String(req.body.aiMode).trim().toLowerCase();
            if (!VALID_AI_MODES.includes(mode)) {
                throw new validation_error_1.default(`aiMode must be one of: ${VALID_AI_MODES.join(", ")}`);
            }
            settings.aiMode = mode;
        }
        if (req.body?.dailyAiCallLimit !== undefined) {
            const limit = Number(req.body.dailyAiCallLimit);
            if (!Number.isFinite(limit) || limit < 0 || limit > 50000) {
                throw new validation_error_1.default("dailyAiCallLimit must be a number between 0 (unlimited) and 50,000");
            }
            settings.dailyAiCallLimit = Math.floor(limit);
        }
        settings.updatedBy = req?.auth?.userId || null;
        await settings.save();
        (0, PlatformSettings_1.invalidatePlatformSettingsCache)();
        const usage = (0, gemini_1.getDailyAiUsage)(settings.dailyAiCallLimit);
        res.status(200).json({
            message: `AI budget mode updated to "${settings.aiMode}"`,
            aiMode: settings.aiMode,
            effectiveMode: settings.aiMode === "off" || usage.budgetExhausted
                ? "off"
                : settings.aiMode,
            dailyAiCallLimit: settings.dailyAiCallLimit,
            geminiKeyConfigured: (0, gemini_1.isGeminiConfigured)(),
            usage,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.updateAdminAiSettings = updateAdminAiSettings;
