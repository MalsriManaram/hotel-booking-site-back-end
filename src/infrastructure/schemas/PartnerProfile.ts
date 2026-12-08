import mongoose from "mongoose";

const partnerProfileSchema = new mongoose.Schema(
  {
    userId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    businessName: {
      type: String,
      default: "",
      trim: true,
    },
    contactName: {
      type: String,
      default: "",
      trim: true,
    },
    contactEmail: {
      type: String,
      default: "",
      trim: true,
    },
    contactPhone: {
      type: String,
      default: "",
      trim: true,
    },
    whatsappNumber: {
      type: String,
      default: "",
      trim: true,
    },
    city: {
      type: String,
      default: "",
      trim: true,
    },
    country: {
      type: String,
      default: "",
      trim: true,
    },
    payoutBankDetails: {
      bankName: { type: String, default: "", trim: true },
      branchName: { type: String, default: "", trim: true },
      accountName: { type: String, default: "", trim: true },
      accountNumber: { type: String, default: "", trim: true },
      swiftCode: { type: String, default: "", trim: true },
    },
    onboardingSource: {
      type: String,
      enum: ["admin_manual", "self_registered"],
      default: "self_registered",
    },
    mustChangePassword: {
      type: Boolean,
      default: false,
    },
    bankDetailsUpdatedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

export default mongoose.model("PartnerProfile", partnerProfileSchema);
