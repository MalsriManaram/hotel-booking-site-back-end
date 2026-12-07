import mongoose from "mongoose";

export type PlatformAiMode = "auto" | "minimal" | "full" | "off";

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
    aiMode: {
      type: String,
      enum: ["auto", "minimal", "full", "off"],
      default: "auto",
    },
    dailyAiCallLimit: {
      type: Number,
      default: 200,
      min: 0,
      max: 50000,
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

let cachedSettings: any = null;
let cachedSettingsExpiresAt = 0;
const SETTINGS_CACHE_TTL_MS = 30_000;

export function invalidatePlatformSettingsCache() {
  cachedSettings = null;
  cachedSettingsExpiresAt = 0;
}

export async function getPlatformSettings() {
  let settings = await PlatformSettings.findOne({ key: "global" });
  if (!settings) {
    settings = await PlatformSettings.create({
      key: "global",
      defaultCommissionRate: 10,
      aiMode: "auto",
      dailyAiCallLimit: 200,
    });
  }
  cachedSettings = settings.toObject();
  cachedSettingsExpiresAt = Date.now() + SETTINGS_CACHE_TTL_MS;
  return settings;
}

export async function getCachedPlatformSettings(): Promise<{
  defaultCommissionRate: number;
  aiMode: PlatformAiMode;
  dailyAiCallLimit: number;
}> {
  if (cachedSettings && Date.now() < cachedSettingsExpiresAt) {
    return {
      defaultCommissionRate: Number(cachedSettings.defaultCommissionRate ?? 10),
      aiMode: (cachedSettings.aiMode as PlatformAiMode) || "auto",
      dailyAiCallLimit: Number(cachedSettings.dailyAiCallLimit ?? 200),
    };
  }
  const doc = await getPlatformSettings();
  return {
    defaultCommissionRate: Number(doc.defaultCommissionRate ?? 10),
    aiMode: ((doc as any).aiMode as PlatformAiMode) || "auto",
    dailyAiCallLimit: Number((doc as any).dailyAiCallLimit ?? 200),
  };
}

export default PlatformSettings;
