"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.PUBLIC_HOTEL_FILTER = void 0;
exports.slugifyRoomKey = slugifyRoomKey;
exports.normalizeRoomTypes = normalizeRoomTypes;
exports.buildDefaultRoomTypes = buildDefaultRoomTypes;
exports.inferSmartTags = inferSmartTags;
exports.normalizeHotelDoc = normalizeHotelDoc;
const mongoose_1 = __importDefault(require("mongoose"));
const roomTypeSchema = new mongoose_1.default.Schema({
    roomKey: {
        type: String,
        trim: true,
        lowercase: true,
    },
    type: {
        type: String,
        trim: true,
        default: "custom",
    },
    // Optional hotel-specific category name (empty when roomOrganizationMode === "rooms_only")
    categoryLabel: {
        type: String,
        default: "",
        trim: true,
    },
    name: {
        type: String,
        required: true,
    },
    description: {
        type: String,
        default: "",
        trim: true,
    },
    price: {
        type: Number,
        required: true,
        min: 0,
    },
    capacityAdults: {
        type: Number,
        default: 2,
        min: 1,
    },
    capacityChildren: {
        type: Number,
        default: 2,
        min: 0,
    },
    totalRooms: {
        type: Number,
        default: 4,
        min: 0,
    },
    isActive: {
        type: Boolean,
        default: true,
    },
}, { _id: false });
function slugifyRoomKey(raw) {
    return String(raw || "room")
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "") || "room";
}
function normalizeRoomTypes(roomTypes, fallbackBasePrice = 100, mode = "categories") {
    const source = Array.isArray(roomTypes) && roomTypes.length > 0
        ? roomTypes
        : buildDefaultRoomTypes(fallbackBasePrice);
    const isRoomsOnly = mode === "rooms_only";
    const usedKeys = new Set();
    return source.map((rt, index) => {
        const cleanName = String(rt.name || "").trim() || `Room ${index + 1}`;
        const cleanCategory = isRoomsOnly
            ? ""
            : String(rt.categoryLabel !== undefined && rt.categoryLabel !== null
                ? rt.categoryLabel
                : rt.type && rt.type !== "custom" && rt.type !== "room"
                    ? rt.type
                    : "").trim();
        const normalizedType = isRoomsOnly
            ? "room"
            : String(rt.type || (cleanCategory ? slugifyRoomKey(cleanCategory) : "custom")).trim() ||
                "custom";
        const rawKey = rt.roomKey
            ? slugifyRoomKey(rt.roomKey)
            : isRoomsOnly
                ? slugifyRoomKey(cleanName || `room-${index + 1}`)
                : usedKeys.has(slugifyRoomKey(normalizedType))
                    ? slugifyRoomKey(cleanName || `${normalizedType}-${index + 1}`)
                    : slugifyRoomKey(normalizedType || cleanName || `room-${index + 1}`);
        let uniqueKey = rawKey;
        let suffix = 2;
        while (usedKeys.has(uniqueKey)) {
            uniqueKey = `${rawKey}-${suffix}`;
            suffix += 1;
        }
        usedKeys.add(uniqueKey);
        return {
            roomKey: uniqueKey,
            type: normalizedType,
            categoryLabel: cleanCategory,
            name: cleanName,
            description: rt.description || "",
            price: Math.max(0, Number(rt.price) || fallbackBasePrice),
            capacityAdults: Math.max(1, Number(rt.capacityAdults) || 2),
            capacityChildren: Math.max(0, Number(rt.capacityChildren) || 0),
            totalRooms: Math.max(0, Number(rt.totalRooms ?? (isRoomsOnly ? 1 : 4))),
            isActive: rt.isActive !== false,
        };
    });
}
const hotelSchema = new mongoose_1.default.Schema({
    name: {
        type: String,
        required: true,
        trim: true,
    },
    location: {
        type: String,
        required: true,
        trim: true,
    },
    rating: {
        type: Number,
        min: 0,
        max: 5,
        default: 0,
    },
    reviews: {
        type: Number,
        default: 0,
    },
    image: {
        type: String,
        required: true,
    },
    images: {
        type: [String],
        default: [],
    },
    price: {
        type: Number,
        required: true,
        min: 0,
    },
    description: {
        type: String,
        required: true,
    },
    amenities: {
        type: [String],
        default: [],
    },
    roomOrganizationMode: {
        type: String,
        enum: ["categories", "rooms_only"],
        default: "categories",
    },
    roomTypes: {
        type: [roomTypeSchema],
        default: [],
    },
    // Staged Partner edits to Room Categories / Rooms awaiting StayLux Admin approval
    pendingRoomChanges: {
        status: {
            type: String,
            enum: ["none", "pending", "rejected"],
            default: "none",
        },
        roomOrganizationMode: {
            type: String,
            enum: ["categories", "rooms_only"],
            default: "categories",
        },
        roomTypes: {
            type: [roomTypeSchema],
            default: [],
        },
        note: {
            type: String,
            default: "",
            trim: true,
        },
        rejectionReason: {
            type: String,
            default: "",
            trim: true,
        },
        submittedAt: {
            type: Date,
            default: null,
        },
        submittedBy: {
            type: String,
            default: null,
        },
        reviewedAt: {
            type: Date,
            default: null,
        },
        reviewedBy: {
            type: String,
            default: null,
        },
    },
    policies: {
        checkIn: { type: String, default: "14:00" },
        checkOut: { type: String, default: "11:00" },
        freeCancellationHours: { type: Number, default: 48 },
    },
    coordinates: {
        lat: { type: Number, default: null },
        lng: { type: Number, default: null },
    },
    tags: {
        type: [String],
        default: [],
    },
    ownerId: {
        type: String,
        default: null,
        index: true,
    },
    whatsappNumber: {
        type: String,
        default: "",
        trim: true,
    },
    contactEmail: {
        type: String,
        default: "",
        trim: true,
    },
    contactPhone: {
        type: String,
        default: "",
        trim: true,
    },
    // Partner payout bank details (strictly Admin & owning Partner only; never returned publicly)
    payoutBankDetails: {
        bankName: { type: String, default: "", trim: true },
        branchName: { type: String, default: "", trim: true },
        accountName: { type: String, default: "", trim: true },
        accountNumber: { type: String, default: "", trim: true },
        swiftCode: { type: String, default: "", trim: true },
    },
    approvalStatus: {
        type: String,
        enum: ["pending", "approved", "rejected", "suspended"],
        default: "approved",
        index: true,
    },
    rejectionReason: {
        type: String,
        default: "",
        trim: true,
    },
    isListed: {
        type: Boolean,
        default: true,
    },
    commissionRate: {
        type: Number,
        default: null,
        min: 0,
        max: 50,
    },
    // Persisted AI review summary so Gemini does not re-generate after restarts
    aiReviewSummary: {
        type: String,
        default: "",
    },
    aiReviewSummaryKey: {
        type: String,
        default: "",
    },
}, { timestamps: true });
hotelSchema.index({ approvalStatus: 1, isListed: 1, createdAt: -1 });
exports.PUBLIC_HOTEL_FILTER = {
    $and: [
        {
            $or: [
                { approvalStatus: "approved" },
                { approvalStatus: { $exists: false } },
            ],
        },
        { isListed: { $ne: false } },
    ],
};
function buildDefaultRoomTypes(basePrice) {
    const base = Math.max(1, Math.round(basePrice || 100));
    return [
        {
            roomKey: "single",
            type: "single",
            name: "Classic Single Room",
            description: "",
            price: base,
            capacityAdults: 2,
            capacityChildren: 1,
            totalRooms: 5,
            isActive: true,
        },
        {
            roomKey: "double",
            type: "double",
            name: "Superior Double Room",
            description: "",
            price: Math.round(base * 1.3),
            capacityAdults: 3,
            capacityChildren: 2,
            totalRooms: 5,
            isActive: true,
        },
        {
            roomKey: "deluxe",
            type: "deluxe",
            name: "Deluxe Panoramic Room",
            description: "",
            price: Math.round(base * 1.65),
            capacityAdults: 4,
            capacityChildren: 2,
            totalRooms: 3,
            isActive: true,
        },
        {
            roomKey: "suite",
            type: "suite",
            name: "Executive Luxury Suite",
            description: "",
            price: Math.round(base * 2.15),
            capacityAdults: 5,
            capacityChildren: 3,
            totalRooms: 2,
            isActive: true,
        },
    ];
}
function inferSmartTags(hotel) {
    if (hotel.tags && hotel.tags.length > 0)
        return hotel.tags;
    const text = `${hotel.description || ""} ${(hotel.amenities || []).join(" ")}`.toLowerCase();
    const tags = [];
    if (/romantic|couple|dreamy|honeymoon|sunset|charm/.test(text)) {
        tags.push("Romantic Escape");
    }
    if (/harbour|beach|ocean|sea|waterfront|island|coast/.test(text)) {
        tags.push("Waterfront View");
    }
    if (/heart of|central|city|metro|urban|downtown|shopping/.test(text)) {
        tags.push("City Center");
    }
    if (/serene|tranquil|garden|retreat|spa|sanctuary|peace/.test(text)) {
        tags.push("Wellness & Retreat");
    }
    if ((hotel.price || 0) >= 250 || /palace|michelin|opulent|luxury/.test(text)) {
        tags.push("Ultra Luxury");
    }
    else if ((hotel.price || 0) > 0 && (hotel.price || 0) <= 160) {
        tags.push("Great Value");
    }
    if ((hotel.rating || 0) >= 4.8) {
        tags.push("Top Rated");
    }
    return tags.slice(0, 3);
}
function normalizeHotelDoc(doc, options) {
    if (!doc)
        return null;
    const includePrivate = typeof options === "object" && options !== null
        ? Boolean(options.includePrivateContact)
        : false;
    const obj = typeof doc.toObject === "function" ? doc.toObject() : { ...doc };
    const basePrice = Number(obj.price) || 100;
    const mode = obj.roomOrganizationMode === "rooms_only" ? "rooms_only" : "categories";
    obj.roomOrganizationMode = mode;
    obj.roomTypes =
        Array.isArray(obj.roomTypes) && obj.roomTypes.length > 0
            ? normalizeRoomTypes(obj.roomTypes, basePrice, mode)
            : [];
    obj.amenities = Array.isArray(obj.amenities)
        ? obj.amenities.map((a) => String(a || "").trim()).filter(Boolean)
        : [];
    if (!obj.images || obj.images.length === 0) {
        obj.images = obj.image ? [obj.image] : [];
    }
    else if (obj.image && !obj.images.includes(obj.image)) {
        obj.images = [obj.image, ...obj.images];
    }
    obj.policies = obj.policies || {};
    obj.tags = Array.isArray(obj.tags)
        ? obj.tags.map((t) => String(t || "").trim()).filter(Boolean)
        : [];
    if (!obj.approvalStatus)
        obj.approvalStatus = "approved";
    if (obj.isListed === undefined)
        obj.isListed = true;
    if (includePrivate) {
        if (obj.whatsappNumber === undefined)
            obj.whatsappNumber = "";
        if (obj.contactEmail === undefined)
            obj.contactEmail = "";
        if (obj.contactPhone === undefined)
            obj.contactPhone = "";
        if (obj.commissionRate === undefined)
            obj.commissionRate = null;
        obj.payoutBankDetails = {
            bankName: obj.payoutBankDetails?.bankName || "",
            branchName: obj.payoutBankDetails?.branchName || "",
            accountName: obj.payoutBankDetails?.accountName || "",
            accountNumber: obj.payoutBankDetails?.accountNumber || "",
            swiftCode: obj.payoutBankDetails?.swiftCode || "",
        };
        obj.pendingRoomChanges = obj.pendingRoomChanges?.status
            ? {
                status: obj.pendingRoomChanges.status,
                roomOrganizationMode: obj.pendingRoomChanges.roomOrganizationMode === "rooms_only"
                    ? "rooms_only"
                    : "categories",
                roomTypes: Array.isArray(obj.pendingRoomChanges.roomTypes)
                    ? obj.pendingRoomChanges.roomTypes
                    : [],
                note: obj.pendingRoomChanges.note || "",
                rejectionReason: obj.pendingRoomChanges.rejectionReason || "",
                submittedAt: obj.pendingRoomChanges.submittedAt || null,
                reviewedAt: obj.pendingRoomChanges.reviewedAt || null,
            }
            : {
                status: "none",
                roomOrganizationMode: mode,
                roomTypes: [],
                note: "",
                rejectionReason: "",
                submittedAt: null,
                reviewedAt: null,
            };
    }
    else {
        // Admin-mediated privacy wall: strip direct hotel contact & payout details from public guest APIs
        delete obj.whatsappNumber;
        delete obj.contactEmail;
        delete obj.contactPhone;
        delete obj.payoutBankDetails;
        delete obj.commissionRate;
        delete obj.pendingRoomChanges;
    }
    return obj;
}
exports.default = mongoose_1.default.model("Hotel", hotelSchema);
