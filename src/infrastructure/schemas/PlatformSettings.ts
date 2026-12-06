import mongoose from "mongoose";

const platformSettingsSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      default: "global",
      unique: true,
    },
    defaultCommissionRate: {
      type: Number,
      default: 10,
      min: 0,
      max: 50,
    },
    updatedBy: {
      type: String,
      default: null,
    },
  },
  { timestamps: true }
);

const PlatformSettings = mongoose.model(
  "PlatformSettings",
  platformSettingsSchema
);

export async function getPlatformSettings() {
  let settings = await PlatformSettings.findOne({ key: "global" });
  if (!settings) {
    settings = await PlatformSettings.create({
      key: "global",
      defaultCommissionRate: 10,
    });
  }
  return settings;
}

export default PlatformSettings;
