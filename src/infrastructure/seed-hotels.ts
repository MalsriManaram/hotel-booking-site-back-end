import Hotel, { inferSmartTags, normalizeRoomTypes } from "./schemas/Hotel";
import { SAMPLE_HOTELS } from "./data";

let backfillCompleted = false;

const LEGACY_GENERIC_AMENITIES = [
  "Free Wi-Fi",
  "Restaurant",
  "Flat-screen TV",
  "Coffee maker",
  "Air Conditioning",
  "24/7 Front Desk",
];

function isLegacyGenericAmenities(arr: unknown): boolean {
  if (!Array.isArray(arr) || arr.length !== LEGACY_GENERIC_AMENITIES.length) {
    return false;
  }
  return LEGACY_GENERIC_AMENITIES.every((item, i) => arr[i] === item);
}

/**
 * Safely enriches existing hotels in MongoDB with any missing partner-required fields
 * (WhatsApp desk number, reservations email, front desk phone, coordinates, tags,
 * amenities, policies, and roomKeys) without overwriting fields already customized
 * by admins or hotel partners.
 * Also seeds sample hotels if the database has zero hotels.
 */
export async function ensureExistingHotelsPartnerReady() {
  if (backfillCompleted) return;
  backfillCompleted = true;

  try {
    const existingCount = await Hotel.countDocuments();
    if (existingCount === 0) {
      const prepared = SAMPLE_HOTELS.map((h) => ({
        ...h,
        tags: inferSmartTags(h),
      }));
      await Hotel.insertMany(prepared);
      return;
    }

    // Fast short-circuit on Vercel serverless cold starts when all hotels are already upgraded
    const needsBackfill = await Hotel.exists({
      $or: [
        { approvalStatus: { $exists: false } },
        { whatsappNumber: { $in: [null, ""] } },
        { "payoutBankDetails.accountNumber": { $in: [null, ""] } },
        { "roomTypes.0.roomKey": { $exists: false } },
      ],
    });
    if (!needsBackfill) {
      return;
    }

    const existingHotels = await Hotel.find().select(
      "name description price rating whatsappNumber contactEmail contactPhone payoutBankDetails approvalStatus isListed coordinates amenities tags policies roomTypes"
    );
    const sampleByName = new Map(
      SAMPLE_HOTELS.map((s) => [s.name.toLowerCase(), s])
    );

    const bulkOps: any[] = [];
    existingHotels.forEach((doc: any, idx: number) => {
      const sample = sampleByName.get(String(doc.name || "").toLowerCase());
      const patch: Record<string, any> = {};

      if (!doc.whatsappNumber) {
        patch.whatsappNumber =
          sample?.whatsappNumber ||
          `+9477000${String(1000 + idx).slice(-4)}`;
      }
      if (!doc.contactEmail) {
        const slug = String(doc.name || "hotel")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "");
        patch.contactEmail =
          sample?.contactEmail || `reservations@${slug || "property"}.example.com`;
      }
      if (!doc.contactPhone) {
        patch.contactPhone =
          sample?.contactPhone || patch.whatsappNumber || doc.whatsappNumber;
      }
      if (!doc.payoutBankDetails?.accountNumber) {
        const banks = [
          {
            bankName: "Bank of Ceylon",
            branchName: "Corporate Branch",
            swiftCode: "BCEYLKLX",
          },
          {
            bankName: "Commercial Bank of Ceylon PLC",
            branchName: "City Office",
            swiftCode: "CCEYLKLX",
          },
          {
            bankName: "Hatton National Bank PLC",
            branchName: "Head Office Branch",
            swiftCode: "HBLILKLX",
          },
        ];
        const bank = banks[idx % banks.length];
        patch.payoutBankDetails = {
          bankName: bank.bankName,
          branchName: bank.branchName,
          accountName: `${doc.name || "Partner Hotel"} Hospitality (Pvt) Ltd`,
          accountNumber: `20007100${String(1000 + idx).slice(-4)}`,
          swiftCode: bank.swiftCode,
        };
      }
      if (!doc.approvalStatus) {
        patch.approvalStatus = "approved";
      }
      if (doc.isListed === undefined) {
        patch.isListed = true;
      }
      if (
        (!doc.coordinates ||
          doc.coordinates.lat == null ||
          doc.coordinates.lng == null) &&
        sample?.coordinates
      ) {
        patch.coordinates = sample.coordinates;
      }

      if (
        sample?.amenities &&
        (!Array.isArray(doc.amenities) ||
          doc.amenities.length === 0 ||
          isLegacyGenericAmenities(doc.amenities))
      ) {
        patch.amenities = sample.amenities;
      }

      if (!Array.isArray(doc.tags) || doc.tags.length === 0) {
        const inferred = inferSmartTags({
          description: doc.description,
          price: doc.price,
          rating: doc.rating,
          amenities: patch.amenities || doc.amenities || [],
        });
        if (inferred.length > 0) {
          patch.tags = inferred;
        }
      }

      if (!doc.policies?.checkIn && sample?.policies) {
        patch.policies = sample.policies;
      }

      const needsRoomUpgrade =
        !Array.isArray(doc.roomTypes) ||
        doc.roomTypes.length === 0 ||
        doc.roomTypes.some((rt: any) => !rt.roomKey);
      if (needsRoomUpgrade) {
        patch.roomTypes = sample?.roomTypes
          ? sample.roomTypes
          : normalizeRoomTypes(doc.roomTypes || [], Number(doc.price) || 150);
      }

      if (Object.keys(patch).length > 0) {
        bulkOps.push({
          updateOne: {
            filter: { _id: doc._id },
            update: { $set: patch },
          },
        });
      }
    });

    if (bulkOps.length > 0) {
      await Hotel.bulkWrite(bulkOps);
    }
  } catch {
    backfillCompleted = false;
  }
}
