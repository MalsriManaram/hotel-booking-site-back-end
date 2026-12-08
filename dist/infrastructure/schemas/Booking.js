"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const mongoose_1 = __importDefault(require("mongoose"));
const bankAccountSubSchema = new mongoose_1.default.Schema({
    bankName: { type: String, default: "", trim: true },
    branchName: { type: String, default: "", trim: true },
    accountName: { type: String, default: "", trim: true },
    accountNumber: { type: String, default: "", trim: true },
}, { _id: false });
const bookingSchema = new mongoose_1.default.Schema({
    bookingRef: {
        type: String,
        index: true,
    },
    hotelId: {
        type: mongoose_1.default.Schema.Types.ObjectId,
        required: true,
        ref: "Hotel",
        index: true,
    },
    userId: {
        type: String,
        required: true,
        index: true,
    },
    firstName: {
        type: String,
        required: true,
    },
    lastName: {
        type: String,
        required: true,
    },
    email: {
        type: String,
        required: true,
    },
    phone: {
        type: String,
        required: true,
    },
    arrivalDate: {
        type: Date,
        required: true,
    },
    departureDate: {
        type: Date,
        required: true,
    },
    roomType: {
        type: String,
        required: true,
    },
    roomKey: {
        type: String,
        default: "",
    },
    roomName: {
        type: String,
        default: "",
    },
    roomsCount: {
        type: Number,
        default: 1,
        min: 1,
    },
    adults: {
        type: Number,
        required: true,
    },
    children: {
        type: Number,
        required: true,
    },
    specialRequests: {
        type: String,
        default: "",
    },
    promoCode: {
        type: String,
        default: "",
    },
    subtotalAmount: {
        type: Number,
        default: 0,
    },
    discountAmount: {
        type: Number,
        default: 0,
    },
    discountFundedBy: {
        type: String,
        enum: ["none", "platform", "hotel"],
        default: "none",
    },
    finalAmount: {
        type: Number,
        default: 0,
    },
    // Platform commission ("website cut") immutable snapshot at booking creation
    commissionRate: {
        type: Number,
        default: 10,
        min: 0,
        max: 50,
    },
    commissionAmount: {
        type: Number,
        default: 0,
        min: 0,
    },
    hotelNetAmount: {
        type: Number,
        default: 0,
        min: 0,
    },
    // Legacy commissionStatus kept for backwards compatibility
    commissionStatus: {
        type: String,
        enum: ["Pending", "Due", "Paid", "Waived"],
        default: "Pending",
        index: true,
    },
    commissionPaidAt: {
        type: Date,
        default: null,
    },
    settlementReference: {
        type: String,
        default: "",
    },
    // Merchant-of-Record Hotel Net Payout Schedule & Overdue Tracking
    payoutStatus: {
        type: String,
        enum: [
            "Pending_Payment",
            "Escrow_Held",
            "Payable",
            "Overdue",
            "Paid_To_Hotel",
            "Voided",
        ],
        default: "Pending_Payment",
        index: true,
    },
    payoutReleaseDate: {
        type: Date,
        default: null,
    },
    payoutDueDate: {
        type: Date,
        default: null,
    },
    payoutPaidAt: {
        type: Date,
        default: null,
    },
    payoutReference: {
        type: String,
        default: "",
    },
    payoutProofImage: {
        type: String,
        default: "",
    },
    payoutProofNote: {
        type: String,
        default: "",
        trim: true,
    },
    payoutReminderCount: {
        type: Number,
        default: 0,
    },
    lastPayoutReminderAt: {
        type: Date,
        default: null,
    },
    payoutDisputeNote: {
        type: String,
        default: "",
    },
    payoutMessages: {
        type: [
            {
                senderRole: {
                    type: String,
                    enum: ["partner", "admin"],
                    required: true,
                },
                senderName: { type: String, default: "" },
                message: { type: String, required: true, trim: true },
                createdAt: { type: Date, default: Date.now },
            },
        ],
        default: [],
    },
    payment: {
        type: String,
        required: true,
    },
    paymentMethod: {
        type: String,
        enum: ["bank_transfer", "whatsapp", "pay_at_hotel", "payhere_sandbox"],
        default: "bank_transfer",
    },
    paymentStatus: {
        type: String,
        enum: [
            "Awaiting_Bank_Transfer",
            "Proof_Submitted",
            "Resubmission_Required",
            "Paid",
            "Refunded",
            "Expired",
            "Pending_WhatsApp",
            "Pay_At_Hotel",
        ],
        default: "Awaiting_Bank_Transfer",
    },
    // 12-hour unpaid hold / slip resubmission deadline & guest bank transfer proof
    paymentExpiresAt: {
        type: Date,
        default: null,
        index: true,
    },
    paymentReference: {
        type: String,
        default: "",
        trim: true,
    },
    paymentProofImage: {
        type: String,
        default: "",
    },
    paymentProofSubmittedAt: {
        type: Date,
        default: null,
    },
    paymentProofSource: {
        type: String,
        enum: ["website", "admin_whatsapp", ""],
        default: "",
    },
    paymentRejectionReason: {
        type: String,
        default: "",
        trim: true,
    },
    paymentRejectedAt: {
        type: Date,
        default: null,
    },
    slipResubmissionCount: {
        type: Number,
        default: 0,
        min: 0,
    },
    // Admin WhatsApp link (never routed to hotel partner)
    whatsappTargetNumber: {
        type: String,
        default: "",
    },
    whatsappOrderUrl: {
        type: String,
        default: "",
    },
    status: {
        type: String,
        enum: [
            "Pending_Payment",
            "Pending_Confirmation",
            "Confirmed",
            "Checked_In",
            "Ongoing",
            "Completed",
            "Canceled",
            "No_Show",
            "Expired",
        ],
        default: "Pending_Payment",
        required: true,
    },
    confirmedAt: {
        type: Date,
        default: null,
    },
    adminConfirmed: {
        type: Boolean,
        default: false,
        index: true,
    },
    adminConfirmedAt: {
        type: Date,
        default: null,
    },
    adminConfirmedBy: {
        type: String,
        default: null,
    },
    canceledBy: {
        type: String,
        enum: ["guest", "hotel", "admin", "system", null],
        default: null,
    },
    cancellationReason: {
        type: String,
        default: "",
    },
    // Post-payment cancellation & bank refund workflow
    refundStatus: {
        type: String,
        enum: ["None", "Refund_Pending", "Refunded"],
        default: "None",
        index: true,
    },
    refundAmount: {
        type: Number,
        default: 0,
        min: 0,
    },
    refundBankDetails: {
        type: bankAccountSubSchema,
        default: null,
    },
    refundReason: {
        type: String,
        default: "",
        trim: true,
    },
    refundRequestedAt: {
        type: Date,
        default: null,
    },
    refundReference: {
        type: String,
        default: "",
    },
    refundProofImage: {
        type: String,
        default: "",
    },
    refundedAt: {
        type: Date,
        default: null,
    },
    // Soft-delete flag so guests can remove old Completed/Canceled/Expired bookings
    // from My Bookings without breaking Admin or Hotel Partner financial audit ledgers.
    hiddenByGuest: {
        type: Boolean,
        default: false,
        index: true,
    },
    // Soft-delete flag so hotel partners can clear old Completed/Canceled/Expired/Voided
    // rows from their portal without breaking Admin accounting records.
    hiddenByPartner: {
        type: Boolean,
        default: false,
        index: true,
    },
}, { timestamps: true });
bookingSchema.index({ hotelId: 1, status: 1, arrivalDate: 1, departureDate: 1 });
bookingSchema.index({ userId: 1, createdAt: -1 });
bookingSchema.index({ status: 1, departureDate: 1 });
bookingSchema.index({ status: 1, paymentExpiresAt: 1 });
bookingSchema.index({ payoutStatus: 1, payoutDueDate: 1 });
exports.default = mongoose_1.default.model("Booking", bookingSchema);
