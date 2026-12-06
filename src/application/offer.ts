import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import Offer from "../infrastructure/schemas/Offer";
import Hotel from "../infrastructure/schemas/Hotel";
import ValidationError from "../domain/errors/validation-error";
import NotFoundError from "../domain/errors/not-found-error";
import ForbiddenError from "../domain/errors/forbidden-error";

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

export async function ensureDefaultOffers() {
  if (seededOffersChecked) return;
  const count = await Offer.countDocuments();
  if (count === 0) {
    await Offer.insertMany(DEFAULT_OFFERS);
  }
  seededOffersChecked = true;
}

const OfferDTO = z.object({
  code: z.string().min(2, "Promo code must be at least 2 characters").max(32),
  title: z.string().min(2, "Title is required").max(120),
  subtitle: z.string().max(240).optional().default(""),
  discountPercent: z.coerce.number().min(1).max(90),
  minNights: z.coerce.number().min(1).default(1),
  allowedRoomTypes: z.array(z.string()).optional().default([]),
  validUntil: z.string().nullable().optional(),
  maxUses: z.coerce.number().min(0).default(0),
  isActive: z.boolean().optional().default(true),
  theme: z.enum(["obsidian", "gold", "charcoal"]).optional().default("obsidian"),
  hotelId: z.string().nullable().optional(),
});

export async function findActiveOffers(hotelId?: string) {
  await ensureDefaultOffers();
  const now = new Date();
  const baseQuery: any = {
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

  const offers = await Offer.find(baseQuery)
    .populate({ path: "hotelId", model: "Hotel", select: "name location image approvalStatus isListed" })
    .sort({ createdAt: -1 });

  return offers.filter((o: any) => {
    if (o.maxUses && o.usedCount >= o.maxUses) return false;
    if (o.scope === "hotel") {
      if (!o.hotelId) return false;
      if (o.hotelId.approvalStatus && o.hotelId.approvalStatus !== "approved") return false;
      if (o.hotelId.isListed === false) return false;
    }
    return true;
  });
}

export const getPublicOffers = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const offers = await findActiveOffers();
    res.status(200).json({ offers });
  } catch (error) {
    next(error);
  }
};

export const getOffersForHotel = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { hotelId } = req.params;
    const offers = await findActiveOffers(hotelId);
    res.status(200).json({ offers });
  } catch (error) {
    next(error);
  }
};

export const getAdminOffers = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    await ensureDefaultOffers();
    const offers = await Offer.find()
      .populate({ path: "hotelId", model: "Hotel", select: "name location" })
      .sort({ createdAt: -1 });
    res.status(200).json({ offers });
  } catch (error) {
    next(error);
  }
};

export const createOffer = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const userId = (req as any)?.auth?.userId || null;
    const parsed = OfferDTO.safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", ")
      );
    }

    const data = parsed.data;
    const normalizedCode = data.code.trim().toUpperCase().replace(/\s+/g, "");
    const exists = await Offer.exists({ code: normalizedCode });
    if (exists) {
      throw new ValidationError(`Promo code ${normalizedCode} already exists`);
    }

    const isHotelScoped = Boolean(data.hotelId);
    const created = await Offer.create({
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
  } catch (error) {
    next(error);
  }
};

export const updateOffer = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { id } = req.params;
    const parsed = OfferDTO.partial().safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", ")
      );
    }

    const payload: any = { ...parsed.data };
    if (payload.code) {
      payload.code = payload.code.trim().toUpperCase().replace(/\s+/g, "");
    }
    if (payload.allowedRoomTypes) {
      payload.allowedRoomTypes = payload.allowedRoomTypes.map((r: string) =>
        r.toLowerCase()
      );
    }
    if ("validUntil" in payload) {
      payload.validUntil = payload.validUntil ? new Date(payload.validUntil) : null;
    }

    const updated = await Offer.findByIdAndUpdate(id, payload, { new: true });
    if (!updated) {
      throw new NotFoundError("Offer not found");
    }

    res.status(200).json({ offer: updated });
  } catch (error) {
    next(error);
  }
};

export const deleteOffer = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { id } = req.params;
    const deleted = await Offer.findByIdAndDelete(id);
    if (!deleted) {
      throw new NotFoundError("Offer not found");
    }
    res.status(200).json({ message: "Offer deleted successfully" });
  } catch (error) {
    next(error);
  }
};

// ================================
// HOTEL PARTNER OFFERS CRUD
// ================================
export const getPartnerOffers = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const userId = (req as any)?.auth?.userId;
    const myHotels = await Hotel.find({ ownerId: userId }, { _id: 1 });
    const hotelIds = myHotels.map((h) => h._id);

    if (hotelIds.length === 0) {
      res.status(200).json({ offers: [] });
      return;
    }

    const offers = await Offer.find({
      scope: "hotel",
      hotelId: { $in: hotelIds },
    })
      .populate({ path: "hotelId", model: "Hotel", select: "name location" })
      .sort({ createdAt: -1 });

    res.status(200).json({ offers });
  } catch (error) {
    next(error);
  }
};

export const createPartnerOffer = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const userId = (req as any)?.auth?.userId;
    const parsed = OfferDTO.safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", ")
      );
    }

    const data = parsed.data;
    if (!data.hotelId) {
      throw new ValidationError("Select which of your hotels this offer applies to");
    }

    const hotel = await Hotel.findById(data.hotelId);
    if (!hotel) {
      throw new NotFoundError("Selected hotel not found");
    }
    if (hotel.ownerId !== userId) {
      throw new ForbiddenError("You can only create offers for your own hotels");
    }

    const normalizedCode = data.code.trim().toUpperCase().replace(/\s+/g, "");
    const exists = await Offer.exists({ code: normalizedCode });
    if (exists) {
      throw new ValidationError(`Promo code ${normalizedCode} already exists`);
    }

    const created = await Offer.create({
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
  } catch (error) {
    next(error);
  }
};

export const updatePartnerOffer = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { id } = req.params;
    const userId = (req as any)?.auth?.userId;

    const existing: any = await Offer.findById(id).populate({
      path: "hotelId",
      model: "Hotel",
      select: "ownerId",
    });
    if (!existing) {
      throw new NotFoundError("Offer not found");
    }
    if (existing.scope !== "hotel" || existing.hotelId?.ownerId !== userId) {
      throw new ForbiddenError("You can only manage offers for your own hotels");
    }

    const parsed = OfferDTO.partial().safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", ")
      );
    }

    const payload: any = { ...parsed.data };
    delete payload.scope;
    delete payload.fundedBy;
    delete payload.createdBy;

    if (payload.hotelId) {
      const targetHotel = await Hotel.findById(payload.hotelId);
      if (!targetHotel || targetHotel.ownerId !== userId) {
        throw new ForbiddenError("You can only assign offers to your own hotels");
      }
    }

    if (payload.code) {
      payload.code = payload.code.trim().toUpperCase().replace(/\s+/g, "");
    }
    if (payload.allowedRoomTypes) {
      payload.allowedRoomTypes = payload.allowedRoomTypes.map((r: string) =>
        r.toLowerCase()
      );
    }
    if ("validUntil" in payload) {
      payload.validUntil = payload.validUntil ? new Date(payload.validUntil) : null;
    }

    const updated = await Offer.findByIdAndUpdate(id, payload, { new: true });
    res.status(200).json({ offer: updated });
  } catch (error) {
    next(error);
  }
};

export const deletePartnerOffer = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { id } = req.params;
    const userId = (req as any)?.auth?.userId;

    const existing: any = await Offer.findById(id).populate({
      path: "hotelId",
      model: "Hotel",
      select: "ownerId",
    });
    if (!existing) {
      throw new NotFoundError("Offer not found");
    }
    if (existing.scope !== "hotel" || existing.hotelId?.ownerId !== userId) {
      throw new ForbiddenError("You can only delete offers for your own hotels");
    }

    await Offer.findByIdAndDelete(id);
    res.status(200).json({ message: "Hotel offer deleted successfully" });
  } catch (error) {
    next(error);
  }
};
