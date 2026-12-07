import { z } from "zod";

export const CreateBookingDTO = z.object({
  hotelId: z
    .string()
    .regex(/^[0-9a-fA-F]{24}$/, "Valid hotel ID is required"),
  firstName: z.string().trim().min(1, "First name is required").max(80),
  lastName: z.string().trim().min(1, "Last name is required").max(80),
  email: z.string().trim().email("Valid email is required").max(160),
  phone: z.string().trim().min(7, "Valid phone number is required").max(30),
  arrivalDate: z.string().min(1, "Arrival date is required"),
  departureDate: z.string().min(1, "Departure date is required"),
  roomType: z.string().min(1, "Room type is required").max(80),
  roomKey: z.string().max(80).optional(),
  roomsCount: z.coerce.number().min(1, "Select at least 1 room").max(50).optional().default(1),
  adults: z.coerce.number().min(1, "At least 1 adult is required").max(50),
  children: z.coerce.number().min(0).max(50).default(0),
  specialRequests: z.string().max(1000).optional().default(""),
  promoCode: z.string().max(40).optional().default(""),
  paymentMethod: z
    .enum(["whatsapp", "pay_at_hotel", "payhere_sandbox"])
    .optional()
    .default("whatsapp"),
  payment: z.coerce.number().optional(),
});
