"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.claimUserRole = exports.deleteMyGuestAccount = void 0;
exports.assertGuestAccountDeletable = assertGuestAccountDeletable;
exports.anonymizeGuestData = anonymizeGuestData;
const express_1 = require("@clerk/express");
const Booking_1 = __importDefault(require("../infrastructure/schemas/Booking"));
const Wishlist_1 = __importDefault(require("../infrastructure/schemas/Wishlist"));
const Review_1 = __importDefault(require("../infrastructure/schemas/Review"));
const authorization_middleware_1 = require("../api/middlewares/authorization-middleware");
const booking_helpers_1 = require("./booking-helpers");
const validation_error_1 = __importDefault(require("../domain/errors/validation-error"));
const forbidden_error_1 = __importDefault(require("../domain/errors/forbidden-error"));
const logger_1 = __importDefault(require("../infrastructure/logger"));
async function assertGuestAccountDeletable(userId) {
    await (0, booking_helpers_1.syncBookingLifecycleStatuses)({ userId });
    const now = new Date();
    const activeUpcoming = await Booking_1.default.countDocuments({
        userId,
        status: { $in: ["Confirmed", "Checked_In", "Ongoing"] },
        departureDate: { $gte: now },
    });
    if (activeUpcoming > 0) {
        throw new validation_error_1.default(`You have ${activeUpcoming} active or upcoming confirmed booking(s). Please complete or cancel them before deleting your profile.`);
    }
    const pendingRefunds = await Booking_1.default.countDocuments({
        userId,
        refundStatus: "Refund_Pending",
    });
    if (pendingRefunds > 0) {
        throw new validation_error_1.default(`You have ${pendingRefunds} pending bank refund(s). Please wait until StayLux Admin completes your refund before deleting your profile.`);
    }
}
async function anonymizeGuestData(userId) {
    // Release any unpaid pending bank transfer holds
    await Booking_1.default.updateMany({
        userId,
        status: { $in: ["Pending_Payment", "Pending_Confirmation"] },
    }, {
        $set: {
            status: "Canceled",
            paymentStatus: "Expired",
            payoutStatus: "Voided",
            commissionStatus: "Waived",
            canceledBy: "guest",
            cancellationReason: "Account deleted by user",
        },
    });
    // Anonymize PII on historical bookings while preserving accounting records
    await Booking_1.default.updateMany({ userId }, {
        $set: {
            firstName: "Deleted",
            lastName: "Guest",
            email: "deleted@anonymized.local",
            phone: "REDACTED",
            specialRequests: "",
            paymentProofImage: "",
            refundBankDetails: null,
            whatsappOrderUrl: "",
        },
    });
    await Promise.all([
        Wishlist_1.default.deleteMany({ userId }),
        Review_1.default.updateMany({ userId }, { $set: { userName: "Deleted Guest", userAvatar: "" } }),
    ]);
}
const deleteMyGuestAccount = async (req, res, next) => {
    try {
        const userId = req?.auth?.userId;
        const role = await (0, authorization_middleware_1.getUserRole)(req);
        if (role === "admin") {
            throw new forbidden_error_1.default("Administrator accounts cannot be self-deleted from the guest portal.");
        }
        if (role === "hotel_partner") {
            throw new validation_error_1.default("Hotel Partner accounts must be closed or deleted from the Hotel Partner Portal (Account & Offboarding tab).");
        }
        await assertGuestAccountDeletable(userId);
        await anonymizeGuestData(userId);
        try {
            await express_1.clerkClient.users.deleteUser(userId);
        }
        catch (err) {
            logger_1.default.warn("Clerk user delete warning:", err?.message ?? err);
        }
        (0, authorization_middleware_1.invalidateRoleCache)(userId);
        res.status(200).json({
            message: "Your StayLux profile has been permanently deleted and personal data anonymized.",
        });
    }
    catch (error) {
        next(error);
    }
};
exports.deleteMyGuestAccount = deleteMyGuestAccount;
const claimUserRole = async (req, res, next) => {
    try {
        const userId = req?.auth?.userId;
        if (!userId) {
            throw new forbidden_error_1.default("Authentication required");
        }
        const user = await express_1.clerkClient.users.getUser(userId);
        const existingRole = user?.publicMetadata?.role;
        if (existingRole === "admin" ||
            existingRole === "hotel_partner" ||
            existingRole === "hotel") {
            res.status(200).json({ role: existingRole });
            return;
        }
        // Do not stamp "user" if this account was just created on /partner/sign-up
        if (user?.unsafeMetadata?.intendedRole === "hotel_partner") {
            res.status(200).json({ role: "pending_partner" });
            return;
        }
        if (existingRole !== "user") {
            await express_1.clerkClient.users.updateUserMetadata(userId, {
                publicMetadata: {
                    ...(user.publicMetadata || {}),
                    role: "user",
                },
            });
            (0, authorization_middleware_1.invalidateRoleCache)(userId);
        }
        res.status(200).json({ role: "user" });
    }
    catch (error) {
        next(error);
    }
};
exports.claimUserRole = claimUserRole;
