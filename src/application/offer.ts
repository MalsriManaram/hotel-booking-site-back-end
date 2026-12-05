import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import Offer from "../infrastructure/schemas/Offer";
import ValidationError from "../domain/errors/validation-error";
import NotFoundError from "../domain/errors/not-found-error";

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
});

export async function findActiveOffers() {
  await ensureDefaultOffers();
  const now = new Date();
  const offers = await Offer.find({
    isActive: true,
    $or: [{ validUntil: null }, { validUntil: { $gte: now } }],
  }).sort({ createdAt: 1 });

  return offers.filter((o) => !o.maxUses || o.usedCount < o.maxUses);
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

export const getAdminOffers = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    await ensureDefaultOffers();
    const offers = await Offer.find().sort({ createdAt: -1 });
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

    const created = await Offer.create({
      ...data,
      code: normalizedCode,
      allowedRoomTypes: (data.allowedRoomTypes || []).map((r) => r.toLowerCase()),
      validUntil: data.validUntil ? new Date(data.validUntil) : null,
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
