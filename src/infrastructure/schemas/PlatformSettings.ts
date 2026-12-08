import mongoose from "mongoose";

export type PlatformAiMode = "auto" | "minimal" | "full" | "off";
export type PayoutReleaseRule =
  | "within_24h"
  | "after_cancel_cutoff"
  | "after_checkin";

export interface PlatformBankDetails {
  bankName: string;
  branchName: string;
  accountName: string;
  accountNumber: string;
  swiftCode: string;
  instructions: string;
}

const DEFAULT_BANK_INSTRUCTIONS =
  "Transfer the exact booking total using your SLX booking reference in the bank transfer remarks, then submit your payment slip via Option 1 (Submit Bank Slip / Transfer Reference Here) or StayLux Admin WhatsApp before the 12-hour hold expires.";

const LEGACY_EMAIL_INSTRUCTIONS_PATTERN = /WhatsApp,\s*email,\s*or\s*upload/i;

export const DEFAULT_BANK_DETAILS: PlatformBankDetails = {
  bankName: "Commercial Bank of Ceylon PLC",
  branchName: "Colombo 03 Corporate Branch",
  accountName: "StayLux Hospitality (Pvt) Ltd",
  accountNumber: "100048297310",
  swiftCode: "CCEYLKLX",
  instructions: DEFAULT_BANK_INSTRUCTIONS,
};

const bankDetailsSchema = new mongoose.Schema(
  {
    bankName: { type: String, default: DEFAULT_BANK_DETAILS.bankName, trim: true },
    branchName: {
      type: String,
      default: DEFAULT_BANK_DETAILS.branchName,
      trim: true,
    },
    accountName: {
      type: String,
      default: DEFAULT_BANK_DETAILS.accountName,
      trim: true,
    },
    accountNumber: {
      type: String,
      default: DEFAULT_BANK_DETAILS.accountNumber,
      trim: true,
    },
    swiftCode: { type: String, default: DEFAULT_BANK_DETAILS.swiftCode, trim: true },
    instructions: {
      type: String,
      default: DEFAULT_BANK_INSTRUCTIONS,
      trim: true,
    },
  },
  { _id: false }
);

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
    bankDetails: {
      type: bankDetailsSchema,
      default: () => ({ ...DEFAULT_BANK_DETAILS }),
    },
    paymentHoldHours: {
      type: Number,
      default: 12,
      min: 1,
      max: 168,
    },
    freeCancellationDays: {
      type: Number,
      default: 7,
      min: 0,
      max: 60,
    },
    payoutReleaseRule: {
      type: String,
      enum: ["within_24h", "after_cancel_cutoff", "after_checkin"],
      default: "within_24h",
    },
    payoutCycleHours: {
      type: Number,
      default: 24,
      min: 1,
      max: 720,
    },
    payoutGraceDays: {
      type: Number,
      default: 1,
      min: 1,
      max: 30,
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
  let settings: any = await PlatformSettings.findOne({ key: "global" });
  if (!settings) {
    settings = await PlatformSettings.create({
      key: "global",
      defaultCommissionRate: 10,
      aiMode: "auto",
      dailyAiCallLimit: 200,
      bankDetails: { ...DEFAULT_BANK_DETAILS },
      paymentHoldHours: 12,
      freeCancellationDays: 7,
      payoutReleaseRule: "within_24h",
      payoutCycleHours: 24,
      payoutGraceDays: 1,
    });
  } else if (
    !settings.bankDetails?.bankName &&
    !settings.bankDetails?.accountNumber
  ) {
    settings.bankDetails = { ...DEFAULT_BANK_DETAILS };
    await settings.save();
  }
  cachedSettings = settings.toObject();
  cachedSettingsExpiresAt = Date.now() + SETTINGS_CACHE_TTL_MS;
  return settings;
}

export async function getCachedPlatformSettings(): Promise<{
  defaultCommissionRate: number;
  aiMode: PlatformAiMode;
  dailyAiCallLimit: number;
  bankDetails: PlatformBankDetails;
  paymentHoldHours: number;
  freeCancellationDays: number;
  payoutReleaseRule: PayoutReleaseRule;
  payoutCycleHours: number;
  payoutGraceDays: number;
}> {
  const src =
    cachedSettings && Date.now() < cachedSettingsExpiresAt
      ? cachedSettings
      : (await getPlatformSettings()).toObject();

  return {
    defaultCommissionRate: Number(src.defaultCommissionRate ?? 10),
    aiMode: (src.aiMode as PlatformAiMode) || "auto",
    dailyAiCallLimit: Number(src.dailyAiCallLimit ?? 200),
    bankDetails: {
      bankName: src.bankDetails?.bankName || DEFAULT_BANK_DETAILS.bankName,
      branchName: src.bankDetails?.branchName || DEFAULT_BANK_DETAILS.branchName,
      accountName: src.bankDetails?.accountName || DEFAULT_BANK_DETAILS.accountName,
      accountNumber:
        src.bankDetails?.accountNumber || DEFAULT_BANK_DETAILS.accountNumber,
      swiftCode: src.bankDetails?.swiftCode || DEFAULT_BANK_DETAILS.swiftCode,
      instructions:
        src.bankDetails?.instructions &&
        !LEGACY_EMAIL_INSTRUCTIONS_PATTERN.test(src.bankDetails.instructions)
          ? src.bankDetails.instructions
          : DEFAULT_BANK_INSTRUCTIONS,
    },
    paymentHoldHours: Math.max(1, Number(src.paymentHoldHours ?? 12)),
    freeCancellationDays: Math.max(0, Number(src.freeCancellationDays ?? 7)),
    payoutReleaseRule:
      src.payoutReleaseRule === "after_checkin" ||
      src.payoutReleaseRule === "after_cancel_cutoff" ||
      src.payoutReleaseRule === "within_24h"
        ? (src.payoutReleaseRule as PayoutReleaseRule)
        : "within_24h",
    payoutCycleHours: Math.max(1, Number(src.payoutCycleHours ?? 24)),
    payoutGraceDays: Math.max(1, Number(src.payoutGraceDays ?? 1)),
  };
}

export default PlatformSettings;
