import { z } from "zod";

const SAFE_IMAGE_URL_RE = /^(?:https?:\/\/|\/assets\/|data:image\/(?:png|jpe?g|webp|gif|avif);base64,)/i;
const SafeImageUrl = z
  .string()
  .trim()
  .min(1, "Image URL is required")
  .refine(
    (val) => SAFE_IMAGE_URL_RE.test(val),
    "Image must be an https://, http://, /assets/, or base64 data:image URL"
  );

export const RoomTypeDTO = z.object({
  roomKey: z.string().max(64).optional(),
  type: z.string().trim().max(60).optional().default("custom"),
  categoryLabel: z.string().trim().max(80).optional().default(""),
  name: z.string().trim().min(1, "Room name is required"),
  description: z.string().max(300).optional().default(""),
  price: z.coerce.number().min(1, "Room price must be at least $1"),
  capacityAdults: z.coerce.number().min(1).default(2),
  capacityChildren: z.coerce.number().min(0).default(1),
  totalRooms: z.coerce.number().min(0).default(1),
  isActive: z.boolean().optional().default(true),
});

export const SubmitRoomChangesDTO = z.object({
  roomOrganizationMode: z
    .enum(["categories", "rooms_only"])
    .default("categories"),
  roomTypes: z
    .array(RoomTypeDTO)
    .min(1, "Add at least one room or room category"),
  note: z.string().trim().max(400).optional().default(""),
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
  image: SafeImageUrl,
  images: z.array(SafeImageUrl).optional(),
  price: z.coerce.number().min(1).optional(),
  description: z.string().min(5, "Description must be at least 5 characters"),
  amenities: z.array(z.string()).optional(),
  roomOrganizationMode: z
    .enum(["categories", "rooms_only"])
    .optional()
    .default("categories"),
  roomTypes: z
    .array(RoomTypeDTO)
    .min(1, "Add at least one room or room category")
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
  payoutBankDetails: z
    .object({
      bankName: z.string().trim().max(120).optional().default(""),
      branchName: z.string().trim().max(120).optional().default(""),
      accountName: z.string().trim().max(120).optional().default(""),
      accountNumber: z.string().trim().max(64).optional().default(""),
      swiftCode: z.string().trim().max(32).optional().default(""),
    })
    .optional(),
  isListed: z.boolean().optional(),
  commissionRate: z.coerce.number().min(0).max(50).nullable().optional(),
  ownerId: z.string().trim().max(120).nullable().optional(),
});

export const UpdateHotelDTO = CreateHotelDTO.omit({ ownerId: true }).partial();
