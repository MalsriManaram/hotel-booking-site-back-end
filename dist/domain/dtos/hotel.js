"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.UpdateHotelDTO = exports.CreateHotelDTO = exports.HotelCoordinatesDTO = exports.HotelPoliciesDTO = exports.RoomTypeDTO = void 0;
const zod_1 = require("zod");
exports.RoomTypeDTO = zod_1.z.object({
    type: zod_1.z.enum(["single", "double", "deluxe", "suite"]),
    name: zod_1.z.string().min(1, "Room name is required"),
    price: zod_1.z.coerce.number().min(1, "Room price must be at least $1"),
    capacityAdults: zod_1.z.coerce.number().min(1).default(2),
    capacityChildren: zod_1.z.coerce.number().min(0).default(1),
    totalRooms: zod_1.z.coerce.number().min(1).default(4),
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
    image: zod_1.z.string().min(1, "Cover image is required"),
    images: zod_1.z.array(zod_1.z.string().min(1)).optional(),
    price: zod_1.z.coerce.number().min(1).optional(),
    description: zod_1.z.string().min(5, "Description must be at least 5 characters"),
    amenities: zod_1.z.array(zod_1.z.string()).optional(),
    roomTypes: zod_1.z
        .array(exports.RoomTypeDTO)
        .min(1, "Add at least one room category")
        .optional(),
    policies: exports.HotelPoliciesDTO.optional(),
    coordinates: exports.HotelCoordinatesDTO,
    tags: zod_1.z.array(zod_1.z.string()).optional(),
});
exports.UpdateHotelDTO = exports.CreateHotelDTO.partial();
