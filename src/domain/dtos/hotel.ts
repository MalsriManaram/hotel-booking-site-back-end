import { z } from "zod";

export const RoomTypeDTO = z.object({
  roomKey: z.string().max(64).optional(),
  type: z
    .enum([
      "single",
      "double",
      "twin",
      "deluxe",
      "suite",
      "family",
      "villa",
      "custom",
    ])
    .default("custom"),
  name: z.string().min(1, "Room name is required"),
  description: z.string().max(300).optional().default(""),
  price: z.coerce.number().min(1, "Room price must be at least $1"),
  capacityAdults: z.coerce.number().min(1).default(2),
  capacityChildren: z.coerce.number().min(0).default(1),
  totalRooms: z.coerce.number().min(0).default(4),
  isActive: z.boolean().optional().default(true),
});

export const HotelPoliciesDTO = z.object({
  checkIn: z.string().default("14:00"),
  checkOut: z.string().default("11:00"),
  freeCancellationHours: z.coerce.number().min(0).default(48),
});

export const HotelCoordinatesDTO = z
  .object({
    lat: z.coerce.number().min(-90).max(90),
    lng: z.coerce.number().min(-180).max(180),
  })
  .nullable()
  .optional();

export const CreateHotelDTO = z.object({
  name: z.string().min(1, "Hotel name is required"),
  location: z.string().min(1, "Location is required"),
  image: z.string().min(1, "Cover image is required"),
  images: z.array(z.string().min(1)).optional(),
  price: z.coerce.number().min(1).optional(),
  description: z.string().min(5, "Description must be at least 5 characters"),
  amenities: z.array(z.string()).optional(),
  roomTypes: z
    .array(RoomTypeDTO)
    .min(1, "Add at least one room category")
    .optional(),
  policies: HotelPoliciesDTO.optional(),
  coordinates: HotelCoordinatesDTO,
  tags: z.array(z.string()).optional(),
  whatsappNumber: z.string().max(30).optional().default(""),
  contactEmail: z
    .string()
    .email("Valid hotel contact email is required")
    .or(z.literal(""))
    .optional()
    .default(""),
  contactPhone: z.string().max(30).optional().default(""),
  isListed: z.boolean().optional(),
  commissionRate: z.coerce.number().min(0).max(50).nullable().optional(),
});

export const UpdateHotelDTO = CreateHotelDTO.partial();
