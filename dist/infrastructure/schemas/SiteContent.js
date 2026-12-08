"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_SITE_CONTENT = void 0;
const mongoose_1 = __importDefault(require("mongoose"));
exports.DEFAULT_SITE_CONTENT = {
    about: {
        eyebrow: "Our Heritage & Philosophy",
        headline: "About StayLux",
        subtitle: "Redefining luxury travel with curated hotel sanctuaries, intelligent discovery, and bespoke human hospitality.",
        heroImage: "/assets/hero/hero.jpg",
        heroBannerTitle: "Experience Luxury Like Never Before",
        missionTitle: "Our Mission",
        missionText: "Founded in 2025, StayLux connects discerning travelers with the world's most exceptional sanctuaries. Combining intelligent preference matching with trusted hospitality partnerships, we personalize every stay — from serene Kyoto garden retreats to iconic Parisian palaces — making luxury travel effortless and memorable.",
        valuesHeading: "Why Discerning Travelers Choose StayLux",
        values: [
            {
                title: "Curated Excellence",
                description: "Every property is vetted for architectural character, comfort, and service.",
            },
            {
                title: "24/7 Admin Concierge Desk",
                description: "StayLux Admin manages your bank transfer verification, WhatsApp & email confirmation, and stay support end-to-end.",
            },
            {
                title: "Global Destinations",
                description: "Iconic city palaces and coastal retreats across Europe, Asia, and Australia.",
            },
        ],
        teamHeading: "Our Team",
        teamImage: "/assets/hero/Team.jpg",
        teamDescription: "Our multidisciplinary team of travel curators, engineers, and hospitality specialists is united by a passion for refined guest experiences. We blend thoughtful design, smart discovery, and warm human service so every stay feels effortless from the first search to farewell breakfast.",
        globalReachHeading: "Our Global Reach",
        highlights: [
            {
                title: "Curated Properties",
                description: "Boutique & five-star residences worldwide",
            },
            {
                title: "24/7 Verified Support",
                description: "Admin-managed WhatsApp, email & bank transfer verification",
            },
            {
                title: "Multi-Currency Ease",
                description: "Transparent rates in USD, LKR, EUR, GBP, AUD, JPY & more",
            },
        ],
    },
    contact: {
        eyebrow: "24/7 Hospitality Desk",
        headline: "Contact StayLux",
        subtitle: "Questions about reservations, bespoke group bookings, or hotel partnerships — our dedicated concierge desk is ready to assist.",
        supportTitle: "Global Concierge & Reservations Desk",
        supportSubtitle: "Available 24/7 via phone, email, and StayLux Admin WhatsApp",
        email: process.env.SUPPORT_EMAIL || "concierge@staylux.com",
        phone: process.env.SUPPORT_PHONE || "+94 11 245 8900",
        whatsappNumber: process.env.WHATSAPP_STORE_NUMBER || "+94771234567",
        address: "No. 42 Galle Road, Colombo 03, Sri Lanka",
        mapLocation: "Colombo 03, Sri Lanka",
        mapTitle: "StayLux Headquarters — Colombo 03",
        responseTimeNote: "We typically respond within 2 hours",
        calloutTitle: "Need Help With a Bank Transfer or Booking?",
        calloutDescription: "Send your SLX booking reference and bank transfer slip via My Bookings or StayLux Admin WhatsApp for fast verification, cancellation assistance, or bespoke requests.",
        socials: {
            facebook: "https://facebook.com",
            twitter: "https://twitter.com",
            instagram: "https://instagram.com",
            linkedin: "https://linkedin.com",
        },
    },
    curatedPackages: [
        {
            title: "Honeymoon & Anniversary Escape",
            tag: "Romantic Package",
            perks: [
                "Complimentary late check-out until 14:00 (subject to availability)",
                "Priority panoramic or garden-view suite allocation",
                "Dedicated StayLux Admin concierge celebration coordination",
            ],
            ctaLink: "/hotels?q=Romantic+luxury+hotel",
        },
        {
            title: "Executive City Workcation",
            tag: "Business & Remote",
            perks: [
                "High-speed Wi-Fi, espresso maker & quiet floor preference",
                "Express check-in & printable corporate expense voucher",
                "Flexible free cancellation window",
            ],
            ctaLink: "/hotels?q=Modern+city+center+hotel+with+wifi",
        },
        {
            title: "Family Cultural Discovery",
            tag: "Family Stays",
            perks: [
                "Spacious Double, Deluxe & Multi-Guest Suite options",
                "Curated 3-day family-friendly city itinerary on request",
                "12-hour room hold with verified bank transfer & 7-day refund protection",
            ],
            ctaLink: "/hotels",
        },
    ],
    loyalty: {
        pointsPerUsd: 10,
        tiers: [
            {
                name: "Classic Member",
                minPoints: 0,
                maxPoints: 1499,
                pointsLabel: "0 – 1,499 pts",
                highlight: "Instant access to member promo codes & saved wishlists",
                badgeClass: "bg-emerald-600 text-white",
            },
            {
                name: "Silver Member",
                minPoints: 1500,
                maxPoints: 4999,
                pointsLabel: "1,500 – 4,999 pts",
                highlight: "Priority WhatsApp concierge desk & early check-in requests",
                badgeClass: "bg-gray-300 text-gray-900",
            },
            {
                name: "Gold Member",
                minPoints: 5000,
                maxPoints: 14999,
                pointsLabel: "5,000 – 14,999 pts",
                highlight: "Complimentary room view upgrades when available",
                badgeClass: "bg-amber-500 text-white",
            },
            {
                name: "Platinum Elite",
                minPoints: 15000,
                maxPoints: null,
                pointsLabel: "15,000+ pts",
                highlight: "Dedicated travel curator & bespoke celebratory amenities",
                badgeClass: "bg-slate-900 text-amber-300",
            },
        ],
    },
    exchangeRates: [
        { code: "USD", symbol: "$", rate: 1, label: "USD ($)" },
        { code: "LKR", symbol: "Rs. ", rate: 300, label: "LKR (Rs.)" },
        { code: "EUR", symbol: "€", rate: 0.92, label: "EUR (€)" },
        { code: "GBP", symbol: "£", rate: 0.79, label: "GBP (£)" },
        { code: "AUD", symbol: "A$", rate: 1.54, label: "AUD (A$)" },
        { code: "JPY", symbol: "¥", rate: 155, label: "JPY (¥)" },
        { code: "INR", symbol: "₹", rate: 84, label: "INR (₹)" },
        { code: "SGD", symbol: "S$", rate: 1.34, label: "SGD (S$)" },
        { code: "AED", symbol: "AED ", rate: 3.67, label: "AED (د.إ)" },
    ],
};
const cardItemSchema = new mongoose_1.default.Schema({
    title: { type: String, required: true, trim: true },
    description: { type: String, required: true, trim: true },
}, { _id: false });
const curatedPackageSchema = new mongoose_1.default.Schema({
    title: { type: String, required: true, trim: true },
    tag: { type: String, default: "", trim: true },
    perks: { type: [String], default: [] },
    ctaLink: { type: String, default: "/hotels", trim: true },
}, { _id: false });
const loyaltyTierSchema = new mongoose_1.default.Schema({
    name: { type: String, required: true, trim: true },
    minPoints: { type: Number, required: true, min: 0 },
    maxPoints: { type: Number, default: null },
    pointsLabel: { type: String, default: "", trim: true },
    highlight: { type: String, default: "", trim: true },
    badgeClass: { type: String, default: "bg-emerald-600 text-white", trim: true },
}, { _id: false });
const exchangeRateSchema = new mongoose_1.default.Schema({
    code: { type: String, required: true, uppercase: true, trim: true },
    symbol: { type: String, required: true, trim: true },
    rate: { type: Number, required: true, min: 0.0001 },
    label: { type: String, required: true, trim: true },
}, { _id: false });
const siteContentSchema = new mongoose_1.default.Schema({
    key: {
        type: String,
        default: "main",
        unique: true,
    },
    about: {
        eyebrow: { type: String, default: exports.DEFAULT_SITE_CONTENT.about.eyebrow },
        headline: { type: String, default: exports.DEFAULT_SITE_CONTENT.about.headline },
        subtitle: { type: String, default: exports.DEFAULT_SITE_CONTENT.about.subtitle },
        heroImage: { type: String, default: exports.DEFAULT_SITE_CONTENT.about.heroImage },
        heroBannerTitle: {
            type: String,
            default: exports.DEFAULT_SITE_CONTENT.about.heroBannerTitle,
        },
        missionTitle: {
            type: String,
            default: exports.DEFAULT_SITE_CONTENT.about.missionTitle,
        },
        missionText: {
            type: String,
            default: exports.DEFAULT_SITE_CONTENT.about.missionText,
        },
        valuesHeading: {
            type: String,
            default: exports.DEFAULT_SITE_CONTENT.about.valuesHeading,
        },
        values: {
            type: [cardItemSchema],
            default: exports.DEFAULT_SITE_CONTENT.about.values,
        },
        teamHeading: {
            type: String,
            default: exports.DEFAULT_SITE_CONTENT.about.teamHeading,
        },
        teamImage: { type: String, default: exports.DEFAULT_SITE_CONTENT.about.teamImage },
        teamDescription: {
            type: String,
            default: exports.DEFAULT_SITE_CONTENT.about.teamDescription,
        },
        globalReachHeading: {
            type: String,
            default: exports.DEFAULT_SITE_CONTENT.about.globalReachHeading,
        },
        highlights: {
            type: [cardItemSchema],
            default: exports.DEFAULT_SITE_CONTENT.about.highlights,
        },
    },
    contact: {
        eyebrow: { type: String, default: exports.DEFAULT_SITE_CONTENT.contact.eyebrow },
        headline: { type: String, default: exports.DEFAULT_SITE_CONTENT.contact.headline },
        subtitle: { type: String, default: exports.DEFAULT_SITE_CONTENT.contact.subtitle },
        supportTitle: {
            type: String,
            default: exports.DEFAULT_SITE_CONTENT.contact.supportTitle,
        },
        supportSubtitle: {
            type: String,
            default: exports.DEFAULT_SITE_CONTENT.contact.supportSubtitle,
        },
        email: { type: String, default: exports.DEFAULT_SITE_CONTENT.contact.email },
        phone: { type: String, default: exports.DEFAULT_SITE_CONTENT.contact.phone },
        whatsappNumber: {
            type: String,
            default: exports.DEFAULT_SITE_CONTENT.contact.whatsappNumber,
        },
        address: { type: String, default: exports.DEFAULT_SITE_CONTENT.contact.address },
        mapLocation: {
            type: String,
            default: exports.DEFAULT_SITE_CONTENT.contact.mapLocation,
        },
        mapTitle: { type: String, default: exports.DEFAULT_SITE_CONTENT.contact.mapTitle },
        responseTimeNote: {
            type: String,
            default: exports.DEFAULT_SITE_CONTENT.contact.responseTimeNote,
        },
        calloutTitle: {
            type: String,
            default: exports.DEFAULT_SITE_CONTENT.contact.calloutTitle,
        },
        calloutDescription: {
            type: String,
            default: exports.DEFAULT_SITE_CONTENT.contact.calloutDescription,
        },
        socials: {
            facebook: {
                type: String,
                default: exports.DEFAULT_SITE_CONTENT.contact.socials.facebook,
            },
            twitter: {
                type: String,
                default: exports.DEFAULT_SITE_CONTENT.contact.socials.twitter,
            },
            instagram: {
                type: String,
                default: exports.DEFAULT_SITE_CONTENT.contact.socials.instagram,
            },
            linkedin: {
                type: String,
                default: exports.DEFAULT_SITE_CONTENT.contact.socials.linkedin,
            },
        },
    },
    curatedPackages: {
        type: [curatedPackageSchema],
        default: exports.DEFAULT_SITE_CONTENT.curatedPackages,
    },
    loyalty: {
        pointsPerUsd: {
            type: Number,
            default: exports.DEFAULT_SITE_CONTENT.loyalty.pointsPerUsd,
            min: 1,
        },
        tiers: {
            type: [loyaltyTierSchema],
            default: exports.DEFAULT_SITE_CONTENT.loyalty.tiers,
        },
    },
    exchangeRates: {
        type: [exchangeRateSchema],
        default: exports.DEFAULT_SITE_CONTENT.exchangeRates,
    },
    updatedBy: {
        type: String,
        default: null,
    },
}, { timestamps: true });
exports.default = mongoose_1.default.model("SiteContent", siteContentSchema);
