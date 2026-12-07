import mongoose from "mongoose";

const bookingSchema = new mongoose.Schema(
  {
    bookingRef: {
      type: String,
      index: true,
    },
    hotelId: {
      type: mongoose.Schema.Types.ObjectId,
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
    payment: {
      type: String,
      required: true,
    },
    paymentMethod: {
      type: String,
      enum: ["whatsapp", "pay_at_hotel", "payhere_sandbox"],
      default: "whatsapp",
    },
    paymentStatus: {
      type: String,
      enum: ["Pending_WhatsApp", "Pay_At_Hotel", "Paid", "Refunded"],
      default: "Pending_WhatsApp",
    },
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
        "Pending_Confirmation",
        "Confirmed",
        "Checked_In",
        "Ongoing",
        "Completed",
        "Canceled",
        "No_Show",
      ],
      default: "Pending_Confirmation",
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
      enum: ["guest", "hotel", "admin", null],
      default: null,
    },
    cancellationReason: {
      type: String,
      default: "",
    },
  },
  { timestamps: true }
);

bookingSchema.index({ hotelId: 1, status: 1, arrivalDate: 1, departureDate: 1 });
bookingSchema.index({ userId: 1, createdAt: -1 });
bookingSchema.index({ status: 1, departureDate: 1 });
bookingSchema.index({ hotelId: 1, commissionStatus: 1 });

export default mongoose.model("Booking", bookingSchema);
