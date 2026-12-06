import mongoose from "mongoose";

const roomBlockSchema = new mongoose.Schema(
  {
    hotelId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hotel",
      required: true,
      index: true,
    },
    roomKey: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },
    startDate: {
      type: Date,
      required: true,
    },
    endDate: {
      type: Date,
      required: true,
    },
    blockedRooms: {
      type: Number,
      required: true,
      min: 1,
    },
    reason: {
      type: String,
      default: "Manual block / Offline reservation",
      trim: true,
    },
    createdBy: {
      type: String,
      required: true,
    },
  },
  { timestamps: true }
);

roomBlockSchema.index({ hotelId: 1, roomKey: 1, startDate: 1, endDate: 1 });

export default mongoose.model("RoomBlock", roomBlockSchema);
