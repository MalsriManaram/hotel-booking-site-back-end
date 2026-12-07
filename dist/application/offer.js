"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.deletePartnerOffer = exports.updatePartnerOffer = exports.createPartnerOffer = exports.getPartnerOffers = exports.deleteOffer = exports.updateOffer = exports.createOffer = exports.getAdminOffers = exports.getOffersForHotel = exports.getPublicOffers = void 0;
exports.ensureDefaultOffers = ensureDefaultOffers;
exports.findActiveOffers = findActiveOffers;
const zod_1 = require("zod");
const Offer_1 = __importDefault(require("../infrastructure/schemas/Offer"));
const Hotel_1 = __importDefault(require("../infrastructure/schemas/Hotel"));
const validation_error_1 = __importDefault(require("../domain/errors/validation-error"));
const not_found_error_1 = __importDefault(require("../domain/errors/not-found-error"));
const forbidden_error_1 = __importDefault(require("../domain/errors/forbidden-error"));
const DEFAULT_OFFERS = [
    {
        code: "STAYLUX10",
        title: "Signature Welcome Privilege",
        subtitle: "Valid on any room category across all global properties",
        discountPercent: 10,
        minNights: 1,
        allowedRoomTypes: [],
        maxUses: 0,
        isActive: true,
        theme: "obsidian",
        scope: "platform",
        fundedBy: "platform",
    },
    {
        code: "WELCOME15",
        title: "Suite & Deluxe Upgrade Offer",
        subtitle: "Elevate your stay in Deluxe Panoramic Rooms & Executive Suites",
        discountPercent: 15,
        minNights: 1,
        allowedRoomTypes: ["deluxe", "suite"],
        maxUses: 0,
        isActive: true,
        theme: "gold",
        scope: "platform",
        fundedBy: "platform",
    },
    {
        code: "LUXURY20",
        title: "Extended Stay Sanctuary",
        subtitle: "Unwind longer with 20% savings on 4+ consecutive nights",
        discountPercent: 20,
        minNights: 4,
        allowedRoomTypes: [],
        maxUses: 0,
        isActive: true,
        theme: "charcoal",
        scope: "platform",
        fundedBy: "platform",
    },
];
let seededOffersChecked = false;
async function ensureDefaultOffers() {
    if (seededOffersChecked)
        return;
    const count = await Offer_1.default.countDocuments();
    if (count === 0) {
        await Offer_1.default.insertMany(DEFAULT_OFFERS);
    }
    seededOffersChecked = true;
}
const OfferDTO = zod_1.z.object({
    code: zod_1.z.string().min(2, "Promo code must be at least 2 characters").max(32),
    title: zod_1.z.string().min(2, "Title is required").max(120),
    subtitle: zod_1.z.string().max(240).optional().default(""),
    discountPercent: zod_1.z.coerce.number().min(1).max(90),
    minNights: zod_1.z.coerce.number().min(1).default(1),
    allowedRoomTypes: zod_1.z.array(zod_1.z.string()).optional().default([]),
    validUntil: zod_1.z.string().nullable().optional(),
    maxUses: zod_1.z.coerce.number().min(0).default(0),
    isActive: zod_1.z.boolean().optional().default(true),
    theme: zod_1.z.enum(["obsidian", "gold", "charcoal"]).optional().default("obsidian"),
    hotelId: zod_1.z.string().nullable().optional(),
});
async function findActiveOffers(hotelId) {
    await ensureDefaultOffers();
    const now = new Date();
    const baseQuery = {
        isActive: true,
        $and: [{ $or: [{ validUntil: null }, { validUntil: { $gte: now } }] }],
    };
    if (hotelId) {
        baseQuery.$and.push({
            $or: [
                { scope: "platform" },
                { scope: { $exists: false } },
                { scope: "hotel", hotelId },
            ],
        });
    }
    const offers = await Offer_1.default.find(baseQuery)
        .populate({ path: "hotelId", model: "Hotel", select: "name location image approvalStatus isListed" })
        .sort({ createdAt: -1 });
    return offers.filter((o) => {
        if (o.maxUses && o.usedCount >= o.maxUses)
            return false;
        if (o.scope === "hotel") {
            if (!o.hotelId)
                return false;
            if (o.hotelId.approvalStatus && o.hotelId.approvalStatus !== "approved")
                return false;
            if (o.hotelId.isListed === false)
                return false;
        }
        return true;
    });
}
const getPublicOffers = async (_req, res, next) => {
    try {
        const offers = await findActiveOffers();
        res.status(200).json({ offers });
    }
    catch (error) {
        next(error);
    }
};
exports.getPublicOffers = getPublicOffers;
const getOffersForHotel = async (req, res, next) => {
    try {
        const { hotelId } = req.params;
        const offers = await findActiveOffers(hotelId);
        res.status(200).json({ offers });
    }
    catch (error) {
        next(error);
    }
};
exports.getOffersForHotel = getOffersForHotel;
const getAdminOffers = async (_req, res, next) => {
    try {
        await ensureDefaultOffers();
        const offers = await Offer_1.default.find()
            .populate({ path: "hotelId", model: "Hotel", select: "name location" })
            .sort({ createdAt: -1 });
        res.status(200).json({ offers });
    }
    catch (error) {
        next(error);
    }
};
exports.getAdminOffers = getAdminOffers;
const createOffer = async (req, res, next) => {
    try {
        const userId = req?.auth?.userId || null;
        const parsed = OfferDTO.safeParse(req.body);
        if (!parsed.success) {
            throw new validation_error_1.default(parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", "));
        }
        const data = parsed.data;
        const normalizedCode = data.code.trim().toUpperCase().replace(/\s+/g, "");
        const exists = await Offer_1.default.exists({ code: normalizedCode });
        if (exists) {
            throw new validation_error_1.default(`Promo code ${normalizedCode} already exists`);
        }
        const isHotelScoped = Boolean(data.hotelId);
        const created = await Offer_1.default.create({
            ...data,
            code: normalizedCode,
            allowedRoomTypes: (data.allowedRoomTypes || []).map((r) => r.toLowerCase()),
            validUntil: data.validUntil ? new Date(data.validUntil) : null,
            scope: isHotelScoped ? "hotel" : "platform",
            hotelId: isHotelScoped ? data.hotelId : null,
            fundedBy: "platform",
            createdBy: userId,
        });
        res.status(201).json({ offer: created });
    }
    catch (error) {
        next(error);
    }
};
exports.createOffer = createOffer;
const updateOffer = async (req, res, next) => {
    try {
        const { id } = req.params;
        const parsed = OfferDTO.partial().safeParse(req.body);
        if (!parsed.success) {
            throw new validation_error_1.default(parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", "));
        }
        const payload = { ...parsed.data };
        if (payload.code) {
            payload.code = payload.code.trim().toUpperCase().replace(/\s+/g, "");
        }
        if (payload.allowedRoomTypes) {
            payload.allowedRoomTypes = payload.allowedRoomTypes.map((r) => r.toLowerCase());
        }
        if ("validUntil" in payload) {
            payload.validUntil = payload.validUntil ? new Date(payload.validUntil) : null;
        }
        const updated = await Offer_1.default.findByIdAndUpdate(id, payload, { new: true });
        if (!updated) {
            throw new not_found_error_1.default("Offer not found");
        }
        res.status(200).json({ offer: updated });
    }
    catch (error) {
        next(error);
    }
};
exports.updateOffer = updateOffer;
const deleteOffer = async (req, res, next) => {
    try {
        const { id } = req.params;
        const deleted = await Offer_1.default.findByIdAndDelete(id);
        if (!deleted) {
            throw new not_found_error_1.default("Offer not found");
        }
        res.status(200).json({ message: "Offer deleted successfully" });
    }
    catch (error) {
        next(error);
    }
};
exports.deleteOffer = deleteOffer;
// ================================
// HOTEL PARTNER OFFERS CRUD
// ================================
const getPartnerOffers = async (req, res, next) => {
    try {
        const userId = req?.auth?.userId;
        const myHotels = await Hotel_1.default.find({ ownerId: userId }, { _id: 1 });
        const hotelIds = myHotels.map((h) => h._id);
        if (hotelIds.length === 0) {
            res.status(200).json({ offers: [] });
            return;
        }
        const offers = await Offer_1.default.find({
            scope: "hotel",
            hotelId: { $in: hotelIds },
        })
            .populate({ path: "hotelId", model: "Hotel", select: "name location" })
            .sort({ createdAt: -1 });
        res.status(200).json({ offers });
    }
    catch (error) {
        next(error);
    }
};
exports.getPartnerOffers = getPartnerOffers;
const createPartnerOffer = async (req, res, next) => {
    try {
        const userId = req?.auth?.userId;
        const parsed = OfferDTO.safeParse(req.body);
        if (!parsed.success) {
            throw new validation_error_1.default(parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", "));
        }
        const data = parsed.data;
        if (!data.hotelId) {
            throw new validation_error_1.default("Select which of your hotels this offer applies to");
        }
        const hotel = await Hotel_1.default.findById(data.hotelId);
        if (!hotel) {
            throw new not_found_error_1.default("Selected hotel not found");
        }
        if (hotel.ownerId !== userId) {
            throw new forbidden_error_1.default("You can only create offers for your own hotels");
        }
        const normalizedCode = data.code.trim().toUpperCase().replace(/\s+/g, "");
        const exists = await Offer_1.default.exists({ code: normalizedCode });
        if (exists) {
            throw new validation_error_1.default(`Promo code ${normalizedCode} already exists`);
        }
        const created = await Offer_1.default.create({
            ...data,
            code: normalizedCode,
            allowedRoomTypes: (data.allowedRoomTypes || []).map((r) => r.toLowerCase()),
            validUntil: data.validUntil ? new Date(data.validUntil) : null,
            scope: "hotel",
            hotelId: hotel._id,
            fundedBy: "hotel",
            createdBy: userId,
        });
        res.status(201).json({ offer: created });
    }
    catch (error) {
        next(error);
    }
};
exports.createPartnerOffer = createPartnerOffer;
const updatePartnerOffer = async (req, res, next) => {
    try {
        const { id } = req.params;
        const userId = req?.auth?.userId;
        const existing = await Offer_1.default.findById(id).populate({
            path: "hotelId",
            model: "Hotel",
            select: "ownerId",
        });
        if (!existing) {
            throw new not_found_error_1.default("Offer not found");
        }
        if (existing.scope !== "hotel" || existing.hotelId?.ownerId !== userId) {
            throw new forbidden_error_1.default("You can only manage offers for your own hotels");
        }
        const parsed = OfferDTO.partial().safeParse(req.body);
        if (!parsed.success) {
            throw new validation_error_1.default(parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", "));
        }
        const payload = { ...parsed.data };
        delete payload.scope;
        delete payload.fundedBy;
        delete payload.createdBy;
        if (payload.hotelId) {
            const targetHotel = await Hotel_1.default.findById(payload.hotelId);
            if (!targetHotel || targetHotel.ownerId !== userId) {
                throw new forbidden_error_1.default("You can only assign offers to your own hotels");
            }
        }
        if (payload.code) {
            payload.code = payload.code.trim().toUpperCase().replace(/\s+/g, "");
        }
        if (payload.allowedRoomTypes) {
            payload.allowedRoomTypes = payload.allowedRoomTypes.map((r) => r.toLowerCase());
        }
        if ("validUntil" in payload) {
            payload.validUntil = payload.validUntil ? new Date(payload.validUntil) : null;
        }
        const updated = await Offer_1.default.findByIdAndUpdate(id, payload, { new: true });
        res.status(200).json({ offer: updated });
    }
    catch (error) {
        next(error);
    }
};
exports.updatePartnerOffer = updatePartnerOffer;
const deletePartnerOffer = async (req, res, next) => {
    try {
        const { id } = req.params;
        const userId = req?.auth?.userId;
        const existing = await Offer_1.default.findById(id).populate({
            path: "hotelId",
            model: "Hotel",
            select: "ownerId",
        });
        if (!existing) {
            throw new not_found_error_1.default("Offer not found");
        }
        if (existing.scope !== "hotel" || existing.hotelId?.ownerId !== userId) {
            throw new forbidden_error_1.default("You can only delete offers for your own hotels");
        }
        await Offer_1.default.findByIdAndDelete(id);
        res.status(200).json({ message: "Hotel offer deleted successfully" });
    }
    catch (error) {
        next(error);
    }
};
exports.deletePartnerOffer = deletePartnerOffer;
