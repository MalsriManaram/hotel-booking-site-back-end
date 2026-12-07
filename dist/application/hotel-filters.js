"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getHotelFilters = void 0;
exports.invalidateHotelFiltersCache = invalidateHotelFiltersCache;
const Hotel_1 = __importStar(require("../infrastructure/schemas/Hotel"));
const Destination_1 = __importDefault(require("../infrastructure/schemas/Destination"));
const seed_hotels_1 = require("../infrastructure/seed-hotels");
const offer_1 = require("./offer");
const destination_1 = require("./destination");
function extractCity(location) {
    const parts = String(location || "")
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean);
    return parts[0] || location || "";
}
function extractCountry(location) {
    const parts = String(location || "")
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean);
    return parts[parts.length - 1] || location || "";
}
function roundUpTo(value, step = 50) {
    return Math.ceil(value / step) * step;
}
let cachedFiltersPayload = null;
let cachedFiltersExpiresAt = 0;
const FILTERS_CACHE_TTL_MS = 60000;
function invalidateHotelFiltersCache() {
    cachedFiltersPayload = null;
    cachedFiltersExpiresAt = 0;
}
/**
 * Returns 100% DB-derived catalog metadata for Home, Explore Hotels,
 * and AI Concierge filters/prompts — eliminating hardcoded frontend lists.
 */
const getHotelFilters = async (_req, res, next) => {
    try {
        if (cachedFiltersPayload && Date.now() < cachedFiltersExpiresAt) {
            res.setHeader("Cache-Control", "public, max-age=60");
            res.status(200).json(cachedFiltersPayload);
            return;
        }
        await Promise.all([
            (0, seed_hotels_1.ensureExistingHotelsPartnerReady)(),
            (0, destination_1.ensureDefaultDestinations)().catch(() => { }),
        ]);
        const [hotelDocs, destinations, activeOffers] = await Promise.all([
            Hotel_1.default.find(Hotel_1.PUBLIC_HOTEL_FILTER)
                .select("name location price rating amenities tags policies description")
                .sort({ rating: -1, createdAt: -1 })
                .lean(),
            Destination_1.default.find({ isActive: true })
                .select("city country filterKey displayOrder")
                .sort({ displayOrder: 1 })
                .lean(),
            (0, offer_1.findActiveOffers)().catch(() => []),
        ]);
        const hotels = hotelDocs.map(Hotel_1.normalizeHotelDoc);
        // 1. Distinct countries/locations from listed hotels
        const countrySet = new Set();
        const amenityCounter = new Map();
        const cancellationCounter = new Map();
        const prices = [];
        for (const h of hotels) {
            const country = extractCountry(h.location);
            if (country)
                countrySet.add(country);
            const price = Number(h.price);
            if (price > 0)
                prices.push(price);
            for (const am of h.amenities || []) {
                const clean = String(am || "").trim();
                if (!clean)
                    continue;
                amenityCounter.set(clean, (amenityCounter.get(clean) || 0) + 1);
            }
            const cancelHrs = Number(h.policies?.freeCancellationHours);
            if (Number.isFinite(cancelHrs) && cancelHrs > 0) {
                cancellationCounter.set(cancelHrs, (cancellationCounter.get(cancelHrs) || 0) + 1);
            }
        }
        const locations = ["ALL", ...Array.from(countrySet)];
        const amenityCounts = Array.from(amenityCounter.entries())
            .map(([name, count]) => ({ name, count }))
            .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
        const amenities = amenityCounts.map((a) => a.name);
        const priceBounds = prices.length > 0
            ? [
                Math.floor(Math.min(...prices) / 10) * 10,
                Math.ceil(Math.max(...prices) / 10) * 10,
            ]
            : [50, 500];
        // 2. Dynamic quick prompts & suggested intents derived from real DB hotels
        const quickPrompts = [];
        const suggestedIntents = [];
        const usedHotelIds = new Set();
        const pickHotel = (predicate) => {
            const found = hotels.find((h) => !usedHotelIds.has(String(h._id)) && predicate(h));
            if (found)
                usedHotelIds.add(String(found._id));
            return found;
        };
        const romanticOrTop = pickHotel((h) => (h.tags || []).some((t) => /romantic/i.test(t))) || pickHotel((h) => Number(h.rating) >= 4.5);
        if (romanticOrTop) {
            const city = extractCity(romanticOrTop.location);
            const ceiling = roundUpTo(Number(romanticOrTop.price) + 30, 50);
            const minR = romanticOrTop.rating >= 4.5 ? " rated 4.5+" : "";
            quickPrompts.push(`Romantic hotel in ${city} under $${ceiling}`);
            suggestedIntents.push({
                title: romanticOrTop.tags?.[0] || `${city} Getaway`,
                prompt: `Romantic stay in ${city} under $${ceiling}${minR}`,
            });
        }
        const waterfrontHotel = pickHotel((h) => (h.tags || []).some((t) => /waterfront|ocean|beach/i.test(t))) ||
            pickHotel((h) => /harbour|ocean|beach|coast|sea|waterfront/i.test(h.description || ""));
        if (waterfrontHotel) {
            const city = extractCity(waterfrontHotel.location);
            const notableAm = (waterfrontHotel.amenities || []).find((a) => /restaurant|pool|beach/i.test(a)) || waterfrontHotel.amenities?.[0];
            quickPrompts.push(`Waterfront luxury stay in ${city}`);
            suggestedIntents.push({
                title: "Waterfront & Views",
                prompt: `Waterfront hotel in ${city}${notableAm ? ` with ${notableAm.toLowerCase()}` : ""}`,
            });
        }
        const wellnessHotel = pickHotel((h) => (h.amenities || []).some((a) => /spa|wellness|garden/i.test(a))) ||
            pickHotel((h) => (h.tags || []).some((t) => /wellness|retreat/i.test(t)));
        if (wellnessHotel) {
            const city = extractCity(wellnessHotel.location);
            quickPrompts.push(`Peaceful retreat in ${city} with spa`);
            suggestedIntents.push({
                title: "Quiet & Wellness",
                prompt: `Peaceful retreat in ${city} with spa`,
            });
        }
        const valueHotel = [...hotels]
            .filter((h) => !usedHotelIds.has(String(h._id)) && Number(h.price) > 0)
            .sort((a, b) => Number(a.price) - Number(b.price))[0];
        if (valueHotel) {
            usedHotelIds.add(String(valueHotel._id));
            const city = extractCity(valueHotel.location);
            const ceiling = roundUpTo(Number(valueHotel.price) + 20, 25);
            const am = valueHotel.amenities?.[0] || "Free Wi-Fi";
            quickPrompts.push(`Affordable stay in ${city} under $${ceiling}`);
            suggestedIntents.push({
                title: "Best Value Stay",
                prompt: `Affordable hotel in ${city} under $${ceiling} with ${am.toLowerCase()}`,
            });
        }
        // Backfill up to 4 prompts if catalog is tiny or homogeneous
        for (const h of hotels) {
            if (quickPrompts.length >= 4 && suggestedIntents.length >= 4)
                break;
            if (usedHotelIds.has(String(h._id)))
                continue;
            usedHotelIds.add(String(h._id));
            const city = extractCity(h.location);
            const tag = h.tags?.[0] || "Luxury Stay";
            const ceiling = roundUpTo(Number(h.price) + 30, 50);
            if (quickPrompts.length < 4) {
                quickPrompts.push(`Top rated stay in ${city} under $${ceiling}`);
            }
            if (suggestedIntents.length < 4) {
                suggestedIntents.push({
                    title: tag,
                    prompt: `Stay in ${city} under $${ceiling}`,
                });
            }
        }
        // 3. Dynamic AI Concierge starter questions from DB hotels, destinations & offers
        const conciergeStarters = [];
        if (quickPrompts[0]) {
            conciergeStarters.push(quickPrompts[0]);
        }
        const firstDest = destinations[0];
        if (firstDest?.city) {
            conciergeStarters.push(`Plan a 3-day ${firstDest.city} itinerary`);
        }
        const multiHotelCountry = Array.from(countrySet).find((c) => hotels.filter((h) => extractCountry(h.location) === c).length >= 2);
        if (multiHotelCountry) {
            conciergeStarters.push(`Compare luxury hotels in ${multiHotelCountry}`);
        }
        else if (hotels[1]) {
            conciergeStarters.push(`Tell me about hotels in ${extractCity(hotels[1].location)}`);
        }
        if (activeOffers.length > 0) {
            conciergeStarters.push("Any active promo codes available?");
        }
        // 4. Offer & Policy highlights for Home banner / Booking dialog
        const maxActiveDiscount = activeOffers.reduce((max, o) => Math.max(max, Number(o.discountPercent) || 0), 0);
        const samplePromoCode = String(activeOffers[0]?.code || "");
        const commonCancellationHours = Array.from(cancellationCounter.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
        const payload = {
            locations,
            amenities,
            amenityCounts,
            priceBounds,
            quickPrompts: quickPrompts.slice(0, 4),
            suggestedIntents: suggestedIntents.slice(0, 4),
            conciergeStarters: conciergeStarters.slice(0, 4),
            maxActiveDiscount,
            samplePromoCode,
            commonCancellationHours,
            totalHotels: hotels.length,
        };
        cachedFiltersPayload = payload;
        cachedFiltersExpiresAt = Date.now() + FILTERS_CACHE_TTL_MS;
        res.setHeader("Cache-Control", "public, max-age=60");
        res.status(200).json(payload);
    }
    catch (error) {
        next(error);
    }
};
exports.getHotelFilters = getHotelFilters;
