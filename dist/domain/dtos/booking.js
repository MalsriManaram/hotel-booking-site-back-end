"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CreateBookingDTO = void 0;
const zod_1 = require("zod");
exports.CreateBookingDTO = zod_1.z.object({
    hotelId: zod_1.z
        .string()
        .regex(/^[0-9a-fA-F]{24}$/, "Valid hotel ID is required"),
    firstName: zod_1.z.string().trim().min(1, "First name is required").max(80),
    lastName: zod_1.z.string().trim().min(1, "Last name is required").max(80),
    email: zod_1.z.string().trim().email("Valid email is required").max(160),
    phone: zod_1.z.string().trim().min(7, "Valid phone number is required").max(30),
    arrivalDate: zod_1.z.string().min(1, "Arrival date is required"),
    departureDate: zod_1.z.string().min(1, "Departure date is required"),
    roomType: zod_1.z.string().min(1, "Room type is required").max(80),
    roomKey: zod_1.z.string().max(80).optional(),
    roomsCount: zod_1.z.coerce.number().min(1, "Select at least 1 room").max(50).optional().default(1),
    adults: zod_1.z.coerce.number().min(1, "At least 1 adult is required").max(50),
    children: zod_1.z.coerce.number().min(0).max(50).default(0),
    specialRequests: zod_1.z.string().max(1000).optional().default(""),
    promoCode: zod_1.z.string().max(40).optional().default(""),
    paymentMethod: zod_1.z
        .enum(["bank_transfer"])
        .optional()
        .default("bank_transfer"),
    payment: zod_1.z.coerce.number().optional(),
});
