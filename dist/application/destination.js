"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.deleteDestination = exports.updateDestination = exports.createDestination = exports.getAdminDestinations = exports.getPublicDestinations = void 0;
exports.ensureDefaultDestinations = ensureDefaultDestinations;
const zod_1 = require("zod");
const Destination_1 = __importDefault(require("../infrastructure/schemas/Destination"));
const validation_error_1 = __importDefault(require("../domain/errors/validation-error"));
const not_found_error_1 = __importDefault(require("../domain/errors/not-found-error"));
const DEFAULT_DESTINATIONS = [
    {
        city: "Paris",
        country: "France",
        filterKey: "France",
        vibe: "Romance & Haute Gastronomy",
        bestSeason: "April – June & Sept – Oct",
        image: "/assets/grid/215355701.jpg",
        summary: "Golden Haussmann boulevards, rooftop views toward the Eiffel Tower, intimate Montmartre bistros, and twilight cruises along the Seine.",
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
        summary: "Sail-lined harbour vistas, architectural icons at Circular Quay, sun-drenched Bondi coastal cliffs, and vibrant waterfront dining.",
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
        summary: "Whispering bamboo groves, lantern-lit Gion teahouses, tranquil temple sanctuaries, and centuries-old kaiseki artistry.",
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
        summary: "Electric neon skylines paired with serene palace gardens, Ginza flagship ateliers, and the highest concentration of Michelin stars on Earth.",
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
        summary: "From the eternal Colosseum and Vatican masterpieces of Rome to Milan's Gothic Duomo spires and Quadrilatero della Moda.",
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
async function ensureDefaultDestinations() {
    if (seededDestinationsChecked)
        return;
    const count = await Destination_1.default.countDocuments();
    if (count === 0) {
        await Destination_1.default.insertMany(DEFAULT_DESTINATIONS);
    }
    seededDestinationsChecked = true;
}
const DestinationDTO = zod_1.z.object({
    city: zod_1.z.string().min(2, "City is required").max(80),
    country: zod_1.z.string().min(2, "Country is required").max(80),
    filterKey: zod_1.z.string().min(2, "Filter key is required").max(80),
    vibe: zod_1.z.string().max(100).optional().default("Curated Luxury"),
    bestSeason: zod_1.z.string().max(100).optional().default("Year-round"),
    image: zod_1.z.string().min(1, "Cover image is required"),
    summary: zod_1.z.string().min(10, "Summary must be at least 10 characters").max(600),
    highlights: zod_1.z.array(zod_1.z.string().min(1)).optional().default([]),
    order: zod_1.z.coerce.number().default(0),
    isActive: zod_1.z.boolean().optional().default(true),
});
const getPublicDestinations = async (_req, res, next) => {
    try {
        await ensureDefaultDestinations();
        const destinations = await Destination_1.default.find({ isActive: true }).sort({
            order: 1,
            createdAt: 1,
        });
        res.status(200).json({ destinations });
    }
    catch (error) {
        next(error);
    }
};
exports.getPublicDestinations = getPublicDestinations;
const getAdminDestinations = async (_req, res, next) => {
    try {
        await ensureDefaultDestinations();
        const destinations = await Destination_1.default.find().sort({
            order: 1,
            createdAt: -1,
        });
        res.status(200).json({ destinations });
    }
    catch (error) {
        next(error);
    }
};
exports.getAdminDestinations = getAdminDestinations;
const createDestination = async (req, res, next) => {
    try {
        const parsed = DestinationDTO.safeParse(req.body);
        if (!parsed.success) {
            throw new validation_error_1.default(parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", "));
        }
        const created = await Destination_1.default.create(parsed.data);
        res.status(201).json({ destination: created });
    }
    catch (error) {
        next(error);
    }
};
exports.createDestination = createDestination;
const updateDestination = async (req, res, next) => {
    try {
        const { id } = req.params;
        const parsed = DestinationDTO.partial().safeParse(req.body);
        if (!parsed.success) {
            throw new validation_error_1.default(parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", "));
        }
        const updated = await Destination_1.default.findByIdAndUpdate(id, parsed.data, {
            new: true,
        });
        if (!updated) {
            throw new not_found_error_1.default("Destination not found");
        }
        res.status(200).json({ destination: updated });
    }
    catch (error) {
        next(error);
    }
};
exports.updateDestination = updateDestination;
const deleteDestination = async (req, res, next) => {
    try {
        const { id } = req.params;
        const deleted = await Destination_1.default.findByIdAndDelete(id);
        if (!deleted) {
            throw new not_found_error_1.default("Destination not found");
        }
        res.status(200).json({ message: "Destination deleted successfully" });
    }
    catch (error) {
        next(error);
    }
};
exports.deleteDestination = deleteDestination;
