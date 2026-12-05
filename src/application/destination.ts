import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import Destination from "../infrastructure/schemas/Destination";
import ValidationError from "../domain/errors/validation-error";
import NotFoundError from "../domain/errors/not-found-error";

const DEFAULT_DESTINATIONS = [
  {
    city: "Paris",
    country: "France",
    filterKey: "France",
    vibe: "Romance & Haute Gastronomy",
    bestSeason: "April – June & Sept – Oct",
    image: "/assets/grid/215355701.jpg",
    summary:
      "Golden Haussmann boulevards, rooftop views toward the Eiffel Tower, intimate Montmartre bistros, and twilight cruises along the Seine.",
    highlights: [
      "Sunrise café & Sacré-Cœur walk in Montmartre",
      "Private evening Louvre & Tuileries promenade",
      "Michelin rooftop dining overlooking the Seine",
    ],
    order: 1,
    isActive: true,
  },
  {
    city: "Sydney",
    country: "Australia",
    filterKey: "Australia",
    vibe: "Harbour Glamour & Coastal Walks",
    bestSeason: "October – April",
    image: "/assets/hero/hero_1.jpg",
    summary:
      "Sail-lined harbour vistas, architectural icons at Circular Quay, sun-drenched Bondi coastal cliffs, and vibrant waterfront dining.",
    highlights: [
      "Private Opera House & Harbour Bridge sunset sail",
      "Bondi-to-Coogee cliffside ocean walk",
      "Darling Harbour contemporary seafood tasting",
    ],
    order: 2,
    isActive: true,
  },
  {
    city: "Kyoto",
    country: "Japan",
    filterKey: "Japan",
    vibe: "Zen Gardens & Timeless Heritage",
    bestSeason: "March – May & Oct – Nov",
    image: "/assets/grid/489672294.jpg",
    summary:
      "Whispering bamboo groves, lantern-lit Gion teahouses, tranquil temple sanctuaries, and centuries-old kaiseki artistry.",
    highlights: [
      "Early-morning Fushimi Inari torii gate ascent",
      "Private matcha tea ceremony in historic Gion",
      "Arashiyama bamboo forest & Zen garden retreat",
    ],
    order: 3,
    isActive: true,
  },
  {
    city: "Tokyo",
    country: "Japan",
    filterKey: "Japan",
    vibe: "Skyline Luxury & Culinary Craft",
    bestSeason: "March – May & Sept – Nov",
    image: "/assets/grid/308797093.jpg",
    summary:
      "Electric neon skylines paired with serene palace gardens, Ginza flagship ateliers, and the highest concentration of Michelin stars on Earth.",
    highlights: [
      "Tokyo Tower & Imperial Palace East Gardens",
      "Tsukiji artisan sushi breakfast & Ginza boutiques",
      "Panoramic Shibuya Sky & Shinjuku cocktail lounges",
    ],
    order: 4,
    isActive: true,
  },
  {
    city: "Rome & Milan",
    country: "Italy",
    filterKey: "Italy",
    vibe: "Renaissance Grandeur & High Fashion",
    bestSeason: "April – June & Sept – Oct",
    image: "/assets/hero/hero.jpg",
    summary:
      "From the eternal Colosseum and Vatican masterpieces of Rome to Milan's Gothic Duomo spires and Quadrilatero della Moda.",
    highlights: [
      "After-hours Vatican & Colosseum heritage tour",
      "Duomo di Milano rooftop terraces & Galleria arcade",
      "Aperitivo in Brera & candlelit Roman trattorias",
    ],
    order: 5,
    isActive: true,
  },
];

let seededDestinationsChecked = false;

export async function ensureDefaultDestinations() {
  if (seededDestinationsChecked) return;
  const count = await Destination.countDocuments();
  if (count === 0) {
    await Destination.insertMany(DEFAULT_DESTINATIONS);
  }
  seededDestinationsChecked = true;
}

const DestinationDTO = z.object({
  city: z.string().min(2, "City is required").max(80),
  country: z.string().min(2, "Country is required").max(80),
  filterKey: z.string().min(2, "Filter key is required").max(80),
  vibe: z.string().max(100).optional().default("Curated Luxury"),
  bestSeason: z.string().max(100).optional().default("Year-round"),
  image: z.string().min(1, "Cover image is required"),
  summary: z.string().min(10, "Summary must be at least 10 characters").max(600),
  highlights: z.array(z.string().min(1)).optional().default([]),
  order: z.coerce.number().default(0),
  isActive: z.boolean().optional().default(true),
});

export const getPublicDestinations = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    await ensureDefaultDestinations();
    const destinations = await Destination.find({ isActive: true }).sort({
      order: 1,
      createdAt: 1,
    });
    res.status(200).json({ destinations });
  } catch (error) {
    next(error);
  }
};

export const getAdminDestinations = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    await ensureDefaultDestinations();
    const destinations = await Destination.find().sort({
      order: 1,
      createdAt: -1,
    });
    res.status(200).json({ destinations });
  } catch (error) {
    next(error);
  }
};

export const createDestination = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const parsed = DestinationDTO.safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", ")
      );
    }
    const created = await Destination.create(parsed.data);
    res.status(201).json({ destination: created });
  } catch (error) {
    next(error);
  }
};

export const updateDestination = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { id } = req.params;
    const parsed = DestinationDTO.partial().safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", ")
      );
    }
    const updated = await Destination.findByIdAndUpdate(id, parsed.data, {
      new: true,
    });
    if (!updated) {
      throw new NotFoundError("Destination not found");
    }
    res.status(200).json({ destination: updated });
  } catch (error) {
    next(error);
  }
};

export const deleteDestination = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { id } = req.params;
    const deleted = await Destination.findByIdAndDelete(id);
    if (!deleted) {
      throw new NotFoundError("Destination not found");
    }
    res.status(200).json({ message: "Destination deleted successfully" });
  } catch (error) {
    next(error);
  }
};
