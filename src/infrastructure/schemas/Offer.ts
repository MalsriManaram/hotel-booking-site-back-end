import mongoose from "mongoose";

const offerSchema = new mongoose.Schema(
  {
    code: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    subtitle: {
      type: String,
      default: "",
      trim: true,
    },
    discountPercent: {
      type: Number,
      required: true,
      min: 1,
      max: 90,
    },
    minNights: {
      type: Number,
      default: 1,
      min: 1,
    },
    allowedRoomTypes: {
      type: [String],
      default: [],
    },
    validUntil: {
      type: Date,
      default: null,
    },
    maxUses: {
      type: Number,
      default: 0,
      min: 0,
    },
    usedCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    theme: {
      type: String,
      enum: ["obsidian", "gold", "charcoal"],
      default: "obsidian",
    },
    scope: {
      type: String,
      enum: ["platform", "hotel"],
      default: "platform",
      index: true,
    },
    hotelId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hotel",
      default: null,
      index: true,
    },
    createdBy: {
      type: String,
      default: null,
    },
    fundedBy: {
      type: String,
      enum: ["platform", "hotel"],
      default: "platform",
    },
  },
  { timestamps: true }
);

export default mongoose.model("Offer", offerSchema);
