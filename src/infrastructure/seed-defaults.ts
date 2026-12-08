import "dotenv/config";
import connectDB from "./db";
import { ensureDefaultSiteContent } from "../application/site-content";
import { DEFAULT_SITE_CONTENT } from "./schemas/SiteContent";
import { getPlatformSettings } from "./schemas/PlatformSettings";
import { ensureExistingHotelsPartnerReady } from "./seed-hotels";
import { ensureDefaultFaqs } from "../application/faq";
import { ensureDefaultDestinations } from "../application/destination";
import Faq from "./schemas/Faq";
import Hotel from "./schemas/Hotel";

async function run() {
  const connected = await connectDB();
  if (!connected) {
    console.error("Failed to connect to MongoDB.");
    process.exit(1);
  }

  const siteContent = await ensureDefaultSiteContent();

  // Ensure all default currencies (USD, LKR, EUR, GBP, AUD, JPY, INR, SGD, AED) are present
  const existingCodes = new Set(
    (siteContent.exchangeRates || []).map((r: any) =>
      String(r.code || "").toUpperCase()
    )
  );
  const missingRates = DEFAULT_SITE_CONTENT.exchangeRates.filter(
    (r) => !existingCodes.has(r.code.toUpperCase())
  );
  if (missingRates.length > 0) {
    siteContent.exchangeRates.push(...missingRates);
    await siteContent.save();
  }
  const settings = await getPlatformSettings();
  await ensureDefaultFaqs();
  await ensureDefaultDestinations();
  await ensureExistingHotelsPartnerReady();

  // Upgrade any legacy seeded FAQ questions to the Bank-Transfer-Only & 7-Day Refund policies
  await Faq.updateOne(
    { question: "How does StayLux Instant WhatsApp Store Checkout work?" },
    {
      $set: {
        category: "Reservations & Bank Transfer",
        question: "How does StayLux Bank Transfer Booking work?",
        answer:
          "When you complete the Booking Dialog on any property, StayLux places a 12-hour room hold with a unique SLX-... booking reference and displays StayLux's official bank account details. Transfer the amount and submit your receipt via Option 1 (Submit Bank Slip / Transfer Reference Here) in My Bookings or StayLux Admin WhatsApp. If an incorrect slip is uploaded, you have 12 hours to resubmit before the booking is automatically canceled. Once Admin verifies the transfer, your official Booking Confirmed email is sent.",
      },
    }
  );
  await Faq.updateOne(
    { question: "Can I choose to Pay at the Property instead?" },
    {
      $set: {
        category: "Reservations & Bank Transfer",
        question: "Can I pay at the hotel on arrival?",
        answer:
          "No. To protect both guests and partner properties, StayLux operates exclusively via verified Bank Transfer to StayLux's official account. All guest communication and booking confirmations are managed by StayLux Admin.",
      },
    }
  );
  await Faq.updateOne(
    { question: "What is the cancellation policy for reservations?" },
    {
      $set: {
        category: "Cancellations & Policies",
        question: "What is the cancellation and refund policy?",
        answer:
          "Unpaid 12-hour holds can be canceled anytime (or auto-expire after 12 hours). Paid & confirmed bookings can be self-canceled in My Account → My Bookings up to 7 days before your arrival date for a full bank transfer refund. Cancellations within 7 days of arrival are non-refundable.",
      },
    }
  );

  const hotelBankCount = await Hotel.countDocuments({
    "payoutBankDetails.accountNumber": { $ne: "" },
  });
  const faqTitles = (await Faq.find().sort({ order: 1 }).lean()).map(
    (f: any) => f.question
  );

  console.log("Seeded SiteContent:", {
    aboutHeadline: siteContent.about?.headline,
    contactEmail: siteContent.contact?.email,
    contactPhone: siteContent.contact?.phone,
    contactWhatsapp: siteContent.contact?.whatsappNumber,
  });
  console.log("Seeded PlatformSettings:", {
    bankName: settings.bankDetails?.bankName,
    accountNumber: settings.bankDetails?.accountNumber,
    paymentHoldHours: settings.paymentHoldHours,
    freeCancellationDays: settings.freeCancellationDays,
  });
  console.log("Hotels with payout bank details:", hotelBankCount);
  console.log("FAQs:", faqTitles);
  process.exit(0);
}

run().catch((err) => {
  console.error("Seed defaults error:", err);
  process.exit(1);
});
