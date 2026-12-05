import mongoose from "mongoose";

const destinationSchema = new mongoose.Schema(
  {
    city: {
      type: String,
      required: true,
      trim: true,
    },
    country: {
      type: String,
      required: true,
      trim: true,
    },
    filterKey: {
      type: String,
      required: true,
      trim: true,
    },
    vibe: {
      type: String,
      default: "Curated Luxury",
      trim: true,
    },
    bestSeason: {
      type: String,
      default: "Year-round",
      trim: true,
    },
    image: {
      type: String,
      required: true,
    },
    summary: {
      type: String,
      required: true,
      trim: true,
    },
    highlights: {
      type: [String],
      default: [],
    },
    order: {
      type: Number,
      default: 0,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  { timestamps: true }
);

export default mongoose.model("Destination", destinationSchema);
