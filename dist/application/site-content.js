"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.resetSiteContent = exports.updateSiteContent = exports.getSiteContent = void 0;
exports.ensureDefaultSiteContent = ensureDefaultSiteContent;
const zod_1 = require("zod");
const SiteContent_1 = __importStar(require("../infrastructure/schemas/SiteContent"));
const validation_error_1 = __importDefault(require("../domain/errors/validation-error"));
const SAFE_HTTP_URL_RE = /^https?:\/\//i;
const SAFE_IMAGE_URL_RE = /^(?:https?:\/\/|\/assets\/|data:image\/(?:png|jpe?g|webp|gif|avif);base64,)/i;
const OptionalSafeHttpUrl = zod_1.z
    .string()
    .trim()
    .max(300)
    .refine((val) => val === "" || SAFE_HTTP_URL_RE.test(val), "URL must start with https:// or http://")
    .optional();
const OptionalSafeImageUrl = zod_1.z
    .string()
    .trim()
    .refine((val) => val === "" || SAFE_IMAGE_URL_RE.test(val), "Image must be an https://, http://, /assets/, or data:image URL")
    .optional();
const CardItemDTO = zod_1.z.object({
    title: zod_1.z.string().trim().min(1, "Card title is required").max(120),
    description: zod_1.z.string().trim().min(1, "Card description is required").max(500),
});
const AboutContentDTO = zod_1.z.object({
    eyebrow: zod_1.z.string().trim().max(120).optional(),
    headline: zod_1.z.string().trim().min(1).max(160).optional(),
    subtitle: zod_1.z.string().trim().max(500).optional(),
    heroImage: OptionalSafeImageUrl,
    heroBannerTitle: zod_1.z.string().trim().max(200).optional(),
    missionTitle: zod_1.z.string().trim().max(120).optional(),
    missionText: zod_1.z.string().trim().max(2000).optional(),
    valuesHeading: zod_1.z.string().trim().max(160).optional(),
    values: zod_1.z.array(CardItemDTO).min(1).max(6).optional(),
    teamHeading: zod_1.z.string().trim().max(120).optional(),
    teamImage: OptionalSafeImageUrl,
    teamDescription: zod_1.z.string().trim().max(2000).optional(),
    globalReachHeading: zod_1.z.string().trim().max(160).optional(),
    highlights: zod_1.z.array(CardItemDTO).min(1).max(6).optional(),
});
const ContactContentDTO = zod_1.z.object({
    eyebrow: zod_1.z.string().trim().max(120).optional(),
    headline: zod_1.z.string().trim().min(1).max(160).optional(),
    subtitle: zod_1.z.string().trim().max(500).optional(),
    supportTitle: zod_1.z.string().trim().max(160).optional(),
    supportSubtitle: zod_1.z.string().trim().max(240).optional(),
    email: zod_1.z.string().trim().email("Valid contact email is required").optional(),
    phone: zod_1.z.string().trim().min(5).max(40).optional(),
    whatsappNumber: zod_1.z.string().trim().min(5).max(40).optional(),
    address: zod_1.z.string().trim().max(240).optional(),
    mapLocation: zod_1.z.string().trim().max(200).optional(),
    mapTitle: zod_1.z.string().trim().max(160).optional(),
    responseTimeNote: zod_1.z.string().trim().max(200).optional(),
    calloutTitle: zod_1.z.string().trim().max(160).optional(),
    calloutDescription: zod_1.z.string().trim().max(600).optional(),
    socials: zod_1.z
        .object({
        facebook: OptionalSafeHttpUrl,
        twitter: OptionalSafeHttpUrl,
        instagram: OptionalSafeHttpUrl,
        linkedin: OptionalSafeHttpUrl,
    })
        .optional(),
});
const CuratedPackageDTO = zod_1.z.object({
    title: zod_1.z.string().trim().min(1).max(160),
    tag: zod_1.z.string().trim().max(80).optional().default(""),
    perks: zod_1.z.array(zod_1.z.string().trim().min(1).max(300)).min(1).max(8),
    ctaLink: zod_1.z.string().trim().max(300).optional().default("/hotels"),
});
const LoyaltyTierDTO = zod_1.z.object({
    name: zod_1.z.string().trim().min(1).max(80),
    minPoints: zod_1.z.coerce.number().min(0),
    maxPoints: zod_1.z.coerce.number().min(0).nullable().optional().default(null),
    pointsLabel: zod_1.z.string().trim().max(80).optional().default(""),
    highlight: zod_1.z.string().trim().max(300).optional().default(""),
    badgeClass: zod_1.z.string().trim().max(120).optional().default("bg-emerald-600 text-white"),
});
const ExchangeRateDTO = zod_1.z.object({
    code: zod_1.z.string().trim().min(2).max(8).toUpperCase(),
    symbol: zod_1.z.string().trim().min(1).max(12),
    rate: zod_1.z.coerce.number().positive(),
    label: zod_1.z.string().trim().min(1).max(40),
});
const UpdateSiteContentDTO = zod_1.z.object({
    about: AboutContentDTO.optional(),
    contact: ContactContentDTO.optional(),
    curatedPackages: zod_1.z.array(CuratedPackageDTO).max(12).optional(),
    loyalty: zod_1.z
        .object({
        pointsPerUsd: zod_1.z.coerce.number().min(1).max(1000).optional(),
        tiers: zod_1.z.array(LoyaltyTierDTO).min(1).max(8).optional(),
    })
        .optional(),
    exchangeRates: zod_1.z.array(ExchangeRateDTO).min(1).max(20).optional(),
});
function pickText(val, fallback) {
    return typeof val === "string" && val.trim().length > 0 ? val : fallback;
}
function mergeWithDefaults(doc) {
    const raw = doc ? (typeof doc.toObject === "function" ? doc.toObject() : doc) : {};
    const rawAbout = raw.about || {};
    const rawContact = raw.contact || {};
    const defAbout = SiteContent_1.DEFAULT_SITE_CONTENT.about;
    const defContact = SiteContent_1.DEFAULT_SITE_CONTENT.contact;
    return {
        about: {
            eyebrow: pickText(rawAbout.eyebrow, defAbout.eyebrow),
            headline: pickText(rawAbout.headline, defAbout.headline),
            subtitle: pickText(rawAbout.subtitle, defAbout.subtitle),
            heroImage: pickText(rawAbout.heroImage, defAbout.heroImage),
            heroBannerTitle: pickText(rawAbout.heroBannerTitle, defAbout.heroBannerTitle),
            missionTitle: pickText(rawAbout.missionTitle, defAbout.missionTitle),
            missionText: pickText(rawAbout.missionText, defAbout.missionText),
            valuesHeading: pickText(rawAbout.valuesHeading, defAbout.valuesHeading),
            values: Array.isArray(rawAbout.values) && rawAbout.values.length > 0
                ? rawAbout.values
                : defAbout.values,
            teamHeading: pickText(rawAbout.teamHeading, defAbout.teamHeading),
            teamImage: pickText(rawAbout.teamImage, defAbout.teamImage),
            teamDescription: pickText(rawAbout.teamDescription, defAbout.teamDescription),
            globalReachHeading: pickText(rawAbout.globalReachHeading, defAbout.globalReachHeading),
            highlights: Array.isArray(rawAbout.highlights) && rawAbout.highlights.length > 0
                ? rawAbout.highlights
                : defAbout.highlights,
        },
        contact: {
            eyebrow: pickText(rawContact.eyebrow, defContact.eyebrow),
            headline: pickText(rawContact.headline, defContact.headline),
            subtitle: pickText(rawContact.subtitle, defContact.subtitle),
            supportTitle: pickText(rawContact.supportTitle, defContact.supportTitle),
            supportSubtitle: pickText(rawContact.supportSubtitle, defContact.supportSubtitle),
            email: pickText(rawContact.email, defContact.email),
            phone: pickText(rawContact.phone, defContact.phone),
            whatsappNumber: pickText(rawContact.whatsappNumber, defContact.whatsappNumber),
            address: pickText(rawContact.address, defContact.address),
            mapLocation: pickText(rawContact.mapLocation, defContact.mapLocation),
            mapTitle: pickText(rawContact.mapTitle, defContact.mapTitle),
            responseTimeNote: pickText(rawContact.responseTimeNote, defContact.responseTimeNote),
            calloutTitle: pickText(rawContact.calloutTitle, defContact.calloutTitle),
            calloutDescription: pickText(rawContact.calloutDescription, defContact.calloutDescription),
            socials: {
                ...defContact.socials,
                ...(rawContact.socials || {}),
            },
        },
        curatedPackages: Array.isArray(raw.curatedPackages) && raw.curatedPackages.length > 0
            ? raw.curatedPackages
            : SiteContent_1.DEFAULT_SITE_CONTENT.curatedPackages,
        loyalty: {
            pointsPerUsd: Number(raw.loyalty?.pointsPerUsd) ||
                SiteContent_1.DEFAULT_SITE_CONTENT.loyalty.pointsPerUsd,
            tiers: Array.isArray(raw.loyalty?.tiers) && raw.loyalty.tiers.length > 0
                ? raw.loyalty.tiers
                : SiteContent_1.DEFAULT_SITE_CONTENT.loyalty.tiers,
        },
        exchangeRates: Array.isArray(raw.exchangeRates) && raw.exchangeRates.length > 0
            ? raw.exchangeRates
            : SiteContent_1.DEFAULT_SITE_CONTENT.exchangeRates,
        updatedAt: raw.updatedAt || null,
    };
}
async function ensureDefaultSiteContent() {
    let doc = await SiteContent_1.default.findOne({ key: "main" });
    if (!doc) {
        doc = await SiteContent_1.default.create({
            key: "main",
            about: SiteContent_1.DEFAULT_SITE_CONTENT.about,
            contact: SiteContent_1.DEFAULT_SITE_CONTENT.contact,
            curatedPackages: SiteContent_1.DEFAULT_SITE_CONTENT.curatedPackages,
            loyalty: SiteContent_1.DEFAULT_SITE_CONTENT.loyalty,
            exchangeRates: SiteContent_1.DEFAULT_SITE_CONTENT.exchangeRates,
        });
        return doc;
    }
    let dirty = false;
    if (!doc.about?.headline || !doc.about?.missionText) {
        doc.about = { ...SiteContent_1.DEFAULT_SITE_CONTENT.about, ...(doc.about?.toObject?.() || doc.about || {}) };
        dirty = true;
    }
    if (!doc.contact?.email) {
        doc.contact = { ...SiteContent_1.DEFAULT_SITE_CONTENT.contact, ...(doc.contact?.toObject?.() || doc.contact || {}) };
        dirty = true;
    }
    if (!doc.contact?.phone) {
        doc.contact.phone = SiteContent_1.DEFAULT_SITE_CONTENT.contact.phone;
        dirty = true;
    }
    if (!doc.contact?.whatsappNumber) {
        doc.contact.whatsappNumber = SiteContent_1.DEFAULT_SITE_CONTENT.contact.whatsappNumber;
        dirty = true;
    }
    if (!Array.isArray(doc.curatedPackages) || doc.curatedPackages.length === 0) {
        doc.curatedPackages = SiteContent_1.DEFAULT_SITE_CONTENT.curatedPackages;
        dirty = true;
    }
    if (!doc.loyalty?.tiers?.length) {
        doc.loyalty = SiteContent_1.DEFAULT_SITE_CONTENT.loyalty;
        dirty = true;
    }
    if (!Array.isArray(doc.exchangeRates) || doc.exchangeRates.length === 0) {
        doc.exchangeRates = SiteContent_1.DEFAULT_SITE_CONTENT.exchangeRates;
        dirty = true;
    }
    if (dirty) {
        await doc.save();
    }
    return doc;
}
const getSiteContent = async (_req, res, next) => {
    try {
        const doc = await ensureDefaultSiteContent();
        res.status(200).json(mergeWithDefaults(doc));
    }
    catch (error) {
        next(error);
    }
};
exports.getSiteContent = getSiteContent;
const updateSiteContent = async (req, res, next) => {
    try {
        const parsed = UpdateSiteContentDTO.safeParse(req.body);
        if (!parsed.success) {
            throw new validation_error_1.default(parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", "));
        }
        let doc = await SiteContent_1.default.findOne({ key: "main" });
        if (!doc) {
            doc = await SiteContent_1.default.create({
                key: "main",
                about: SiteContent_1.DEFAULT_SITE_CONTENT.about,
                contact: SiteContent_1.DEFAULT_SITE_CONTENT.contact,
            });
        }
        const current = mergeWithDefaults(doc);
        if (parsed.data.about) {
            doc.about = {
                ...current.about,
                ...parsed.data.about,
            };
        }
        if (parsed.data.contact) {
            doc.contact = {
                ...current.contact,
                ...parsed.data.contact,
                socials: {
                    ...current.contact.socials,
                    ...(parsed.data.contact.socials || {}),
                },
            };
        }
        if (parsed.data.curatedPackages) {
            doc.curatedPackages = parsed.data.curatedPackages;
        }
        if (parsed.data.loyalty) {
            doc.loyalty = {
                pointsPerUsd: parsed.data.loyalty.pointsPerUsd ?? current.loyalty.pointsPerUsd,
                tiers: parsed.data.loyalty.tiers ?? current.loyalty.tiers,
            };
        }
        if (parsed.data.exchangeRates) {
            doc.exchangeRates = parsed.data.exchangeRates;
        }
        doc.updatedBy = req?.auth?.userId || null;
        await doc.save();
        res.status(200).json({
            message: "Site page content updated",
            ...mergeWithDefaults(doc),
        });
    }
    catch (error) {
        next(error);
    }
};
exports.updateSiteContent = updateSiteContent;
const resetSiteContent = async (req, res, next) => {
    try {
        const updated = await SiteContent_1.default.findOneAndUpdate({ key: "main" }, {
            $set: {
                about: SiteContent_1.DEFAULT_SITE_CONTENT.about,
                contact: SiteContent_1.DEFAULT_SITE_CONTENT.contact,
                updatedBy: req?.auth?.userId || null,
            },
        }, { upsert: true, new: true });
        res.status(200).json({
            message: "About Us and Contact Us reset to default content",
            ...mergeWithDefaults(updated),
        });
    }
    catch (error) {
        next(error);
    }
};
exports.resetSiteContent = resetSiteContent;
