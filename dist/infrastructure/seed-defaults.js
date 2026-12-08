"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
require("dotenv/config");
const db_1 = __importDefault(require("./db"));
const site_content_1 = require("../application/site-content");
const SiteContent_1 = require("./schemas/SiteContent");
const PlatformSettings_1 = require("./schemas/PlatformSettings");
const seed_hotels_1 = require("./seed-hotels");
const faq_1 = require("../application/faq");
const destination_1 = require("../application/destination");
const Faq_1 = __importDefault(require("./schemas/Faq"));
const Hotel_1 = __importDefault(require("./schemas/Hotel"));
async function run() {
    const connected = await (0, db_1.default)();
    if (!connected) {
        console.error("Failed to connect to MongoDB.");
        process.exit(1);
    }
    const siteContent = await (0, site_content_1.ensureDefaultSiteContent)();
    // Ensure all default currencies (USD, LKR, EUR, GBP, AUD, JPY, INR, SGD, AED) are present
    const existingCodes = new Set((siteContent.exchangeRates || []).map((r) => String(r.code || "").toUpperCase()));
    const missingRates = SiteContent_1.DEFAULT_SITE_CONTENT.exchangeRates.filter((r) => !existingCodes.has(r.code.toUpperCase()));
    if (missingRates.length > 0) {
        siteContent.exchangeRates.push(...missingRates);
        await siteContent.save();
    }
    const settings = await (0, PlatformSettings_1.getPlatformSettings)();
    await (0, faq_1.ensureDefaultFaqs)();
    await (0, destination_1.ensureDefaultDestinations)();
    await (0, seed_hotels_1.ensureExistingHotelsPartnerReady)();
    // Upgrade any legacy seeded FAQ questions to the Bank-Transfer-Only & 7-Day Refund policies
    await Faq_1.default.updateOne({ question: "How does StayLux Instant WhatsApp Store Checkout work?" }, {
        $set: {
            category: "Reservations & Bank Transfer",
            question: "How does StayLux Bank Transfer Booking work?",
            answer: "When you complete the Booking Dialog on any property, StayLux places a 12-hour room hold with a unique SLX-... booking reference and displays StayLux's official bank account details. Transfer the amount and submit your receipt via Option 1 (Submit Bank Slip / Transfer Reference Here) in My Bookings or StayLux Admin WhatsApp. If an incorrect slip is uploaded, you have 12 hours to resubmit before the booking is automatically canceled. Once Admin verifies the transfer, your official Booking Confirmed email is sent.",
        },
    });
    await Faq_1.default.updateOne({ question: "Can I choose to Pay at the Property instead?" }, {
        $set: {
            category: "Reservations & Bank Transfer",
            question: "Can I pay at the hotel on arrival?",
            answer: "No. To protect both guests and partner properties, StayLux operates exclusively via verified Bank Transfer to StayLux's official account. All guest communication and booking confirmations are managed by StayLux Admin.",
        },
    });
    await Faq_1.default.updateOne({ question: "What is the cancellation policy for reservations?" }, {
        $set: {
            category: "Cancellations & Policies",
            question: "What is the cancellation and refund policy?",
            answer: "Unpaid 12-hour holds can be canceled anytime (or auto-expire after 12 hours). Paid & confirmed bookings can be self-canceled in My Account → My Bookings up to 7 days before your arrival date for a full bank transfer refund. Cancellations within 7 days of arrival are non-refundable.",
        },
    });
    const hotelBankCount = await Hotel_1.default.countDocuments({
        "payoutBankDetails.accountNumber": { $ne: "" },
    });
    const faqTitles = (await Faq_1.default.find().sort({ order: 1 }).lean()).map((f) => f.question);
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
