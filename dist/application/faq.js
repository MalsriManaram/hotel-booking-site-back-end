"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.deleteFaq = exports.updateFaq = exports.createFaq = exports.getAdminFaqs = exports.getPublicFaqs = void 0;
exports.ensureDefaultFaqs = ensureDefaultFaqs;
const zod_1 = require("zod");
const Faq_1 = __importDefault(require("../infrastructure/schemas/Faq"));
const validation_error_1 = __importDefault(require("../domain/errors/validation-error"));
const not_found_error_1 = __importDefault(require("../domain/errors/not-found-error"));
const DEFAULT_FAQS = [
    {
        category: "Reservations & Bank Transfer",
        question: "How does StayLux Bank Transfer Booking work?",
        answer: "When you complete the Booking Dialog on any property, StayLux places a 12-hour room hold with a unique SLX-... booking reference and displays StayLux's official bank account details. Transfer the amount and submit your receipt via Option 1 (Submit Bank Slip / Transfer Reference Here) in My Bookings or StayLux Admin WhatsApp. If an incorrect slip is uploaded, you have 12 hours to resubmit before the booking is automatically canceled. Once Admin verifies the transfer, your official Booking Confirmed email is sent.",
        order: 1,
        isPublished: true,
    },
    {
        category: "Reservations & Bank Transfer",
        question: "Can I pay at the hotel on arrival?",
        answer: "No. To protect both guests and partner properties, StayLux operates exclusively via verified Bank Transfer to StayLux's official account. All guest communication and booking confirmations are managed by StayLux Admin.",
        order: 2,
        isPublished: true,
    },
    {
        category: "Cancellations & Policies",
        question: "What is the cancellation and refund policy?",
        answer: "Unpaid 12-hour holds can be canceled anytime (or auto-expire after 12 hours). Paid & confirmed bookings can be self-canceled in My Account → My Bookings up to 7 days before your arrival date for a full bank transfer refund. Cancellations within 7 days of arrival are non-refundable.",
        order: 3,
        isPublished: true,
    },
    {
        category: "Cancellations & Policies",
        question: "What are the standard check-in and check-out times?",
        answer: "Standard check-in begins at 14:00 and check-out is until 11:00 unless noted otherwise on the property page. Early check-in or late check-out can be requested in the Special Requests box when booking.",
        order: 4,
        isPublished: true,
    },
    {
        category: "Pricing & Promos",
        question: "How do I switch currencies (USD, LKR, EUR, GBP, AUD, JPY, etc.)?",
        answer: "Click the currency selector (Globe icon) in the top navigation bar at any time to switch displayed nightly rates and totals between USD ($), Sri Lankan Rupees (Rs.), Euro (€), British Pound (£), Australian Dollar (A$), Japanese Yen (¥), Indian Rupee (₹), Singapore Dollar (S$), and UAE Dirham (AED).",
        order: 5,
        isPublished: true,
    },
    {
        category: "Pricing & Promos",
        question: "How do I apply a promo code to my booking?",
        answer: "Open the 'Book Now' modal on your chosen hotel, enter a valid code from our Offers page in the Promo Code field, and click Apply. Your discounted total updates immediately before you submit.",
        order: 6,
        isPublished: true,
    },
    {
        category: "Account & Loyalty",
        question: "How do StayLux Loyalty Points and Wishlists work?",
        answer: "Every non-canceled reservation earns 10 StayLux Reward Points per $1 USD booked, unlocking Silver, Gold, and Platinum Elite perks on your My Account page. You can also tap the Heart icon on any hotel card to save properties to your Wishlist.",
        order: 7,
        isPublished: true,
    },
];
let seededFaqsChecked = false;
async function ensureDefaultFaqs() {
    if (seededFaqsChecked)
        return;
    const count = await Faq_1.default.countDocuments();
    if (count === 0) {
        await Faq_1.default.insertMany(DEFAULT_FAQS);
    }
    seededFaqsChecked = true;
}
const FaqDTO = zod_1.z.object({
    category: zod_1.z.string().min(2, "Category is required").max(80),
    question: zod_1.z.string().min(5, "Question must be at least 5 characters").max(300),
    answer: zod_1.z.string().min(5, "Answer must be at least 5 characters").max(2000),
    order: zod_1.z.coerce.number().default(0),
    isPublished: zod_1.z.boolean().optional().default(true),
});
const getPublicFaqs = async (_req, res, next) => {
    try {
        await ensureDefaultFaqs();
        const faqs = await Faq_1.default.find({ isPublished: true }).sort({
            order: 1,
            createdAt: 1,
        });
        const categories = Array.from(new Set(faqs.map((f) => f.category)));
        res.status(200).json({ faqs, categories });
    }
    catch (error) {
        next(error);
    }
};
exports.getPublicFaqs = getPublicFaqs;
const getAdminFaqs = async (_req, res, next) => {
    try {
        await ensureDefaultFaqs();
        const faqs = await Faq_1.default.find().sort({ order: 1, createdAt: -1 });
        res.status(200).json({ faqs });
    }
    catch (error) {
        next(error);
    }
};
exports.getAdminFaqs = getAdminFaqs;
const createFaq = async (req, res, next) => {
    try {
        const parsed = FaqDTO.safeParse(req.body);
        if (!parsed.success) {
            throw new validation_error_1.default(parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", "));
        }
        const created = await Faq_1.default.create(parsed.data);
        res.status(201).json({ faq: created });
    }
    catch (error) {
        next(error);
    }
};
exports.createFaq = createFaq;
const updateFaq = async (req, res, next) => {
    try {
        const { id } = req.params;
        const parsed = FaqDTO.partial().safeParse(req.body);
        if (!parsed.success) {
            throw new validation_error_1.default(parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", "));
        }
        const updated = await Faq_1.default.findByIdAndUpdate(id, parsed.data, { new: true });
        if (!updated) {
            throw new not_found_error_1.default("FAQ not found");
        }
        res.status(200).json({ faq: updated });
    }
    catch (error) {
        next(error);
    }
};
exports.updateFaq = updateFaq;
const deleteFaq = async (req, res, next) => {
    try {
        const { id } = req.params;
        const deleted = await Faq_1.default.findByIdAndDelete(id);
        if (!deleted) {
            throw new not_found_error_1.default("FAQ not found");
        }
        res.status(200).json({ message: "FAQ deleted successfully" });
    }
    catch (error) {
        next(error);
    }
};
exports.deleteFaq = deleteFaq;
