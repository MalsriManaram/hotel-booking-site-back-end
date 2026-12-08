"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.UpdateHotelDTO = exports.CreateHotelDTO = exports.HotelCoordinatesDTO = exports.HotelPoliciesDTO = exports.SubmitRoomChangesDTO = exports.RoomTypeDTO = void 0;
const zod_1 = require("zod");
const SAFE_IMAGE_URL_RE = /^(?:https?:\/\/|\/assets\/|data:image\/(?:png|jpe?g|webp|gif|avif);base64,)/i;
const SafeImageUrl = zod_1.z
    .string()
    .trim()
    .min(1, "Image URL is required")
    .refine((val) => SAFE_IMAGE_URL_RE.test(val), "Image must be an https://, http://, /assets/, or base64 data:image URL");
exports.RoomTypeDTO = zod_1.z.object({
    roomKey: zod_1.z.string().max(64).optional(),
    type: zod_1.z.string().trim().max(60).optional().default("custom"),
    categoryLabel: zod_1.z.string().trim().max(80).optional().default(""),
    name: zod_1.z.string().trim().min(1, "Room name is required"),
    description: zod_1.z.string().max(300).optional().default(""),
    price: zod_1.z.coerce.number().min(1, "Room price must be at least $1"),
    capacityAdults: zod_1.z.coerce.number().min(1).default(2),
    capacityChildren: zod_1.z.coerce.number().min(0).default(1),
    totalRooms: zod_1.z.coerce.number().min(0).default(1),
    isActive: zod_1.z.boolean().optional().default(true),
});
exports.SubmitRoomChangesDTO = zod_1.z.object({
    roomOrganizationMode: zod_1.z
        .enum(["categories", "rooms_only"])
        .default("categories"),
    roomTypes: zod_1.z
        .array(exports.RoomTypeDTO)
        .min(1, "Add at least one room or room category"),
    note: zod_1.z.string().trim().max(400).optional().default(""),
});
exports.HotelPoliciesDTO = zod_1.z.object({
    checkIn: zod_1.z.string().default("14:00"),
    checkOut: zod_1.z.string().default("11:00"),
    freeCancellationHours: zod_1.z.coerce.number().min(0).default(48),
});
exports.HotelCoordinatesDTO = zod_1.z
    .object({
    lat: zod_1.z.coerce.number().min(-90).max(90),
    lng: zod_1.z.coerce.number().min(-180).max(180),
})
    .nullable()
    .optional();
exports.CreateHotelDTO = zod_1.z.object({
    name: zod_1.z.string().min(1, "Hotel name is required"),
    location: zod_1.z.string().min(1, "Location is required"),
    image: SafeImageUrl,
    images: zod_1.z.array(SafeImageUrl).optional(),
    price: zod_1.z.coerce.number().min(1).optional(),
    description: zod_1.z.string().min(5, "Description must be at least 5 characters"),
    amenities: zod_1.z.array(zod_1.z.string()).optional(),
    roomOrganizationMode: zod_1.z
        .enum(["categories", "rooms_only"])
        .optional()
        .default("categories"),
    roomTypes: zod_1.z
        .array(exports.RoomTypeDTO)
        .min(1, "Add at least one room or room category")
        .optional(),
    policies: exports.HotelPoliciesDTO.optional(),
    coordinates: exports.HotelCoordinatesDTO,
    tags: zod_1.z.array(zod_1.z.string()).optional(),
    whatsappNumber: zod_1.z.string().max(30).optional().default(""),
    contactEmail: zod_1.z
        .string()
        .email("Valid hotel contact email is required")
        .or(zod_1.z.literal(""))
        .optional()
        .default(""),
    contactPhone: zod_1.z.string().max(30).optional().default(""),
    payoutBankDetails: zod_1.z
        .object({
        bankName: zod_1.z.string().trim().max(120).optional().default(""),
        branchName: zod_1.z.string().trim().max(120).optional().default(""),
        accountName: zod_1.z.string().trim().max(120).optional().default(""),
        accountNumber: zod_1.z.string().trim().max(64).optional().default(""),
        swiftCode: zod_1.z.string().trim().max(32).optional().default(""),
    })
        .optional(),
    isListed: zod_1.z.boolean().optional(),
    commissionRate: zod_1.z.coerce.number().min(0).max(50).nullable().optional(),
    ownerId: zod_1.z.string().trim().max(120).nullable().optional(),
});
exports.UpdateHotelDTO = exports.CreateHotelDTO.omit({ ownerId: true }).partial();
