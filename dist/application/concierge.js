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
exports.conciergeChat = void 0;
const Hotel_1 = __importStar(require("../infrastructure/schemas/Hotel"));
const Destination_1 = __importDefault(require("../infrastructure/schemas/Destination"));
const nlp_search_1 = require("./nlp-search");
const gemini_1 = require("./gemini");
const offer_1 = require("./offer");
const destination_1 = require("./destination");
const seed_hotels_1 = require("../infrastructure/seed-hotels");
const logger_1 = __importDefault(require("../infrastructure/logger"));
const MAX_CONCIERGE_MESSAGE_LEN = 400;
const CONCIERGE_CACHE_TTL_MS = 15 * 60000;
const CONCIERGE_CACHE_MAX = 100;
// Caches first-turn AI replies (e.g. starter chips / common questions) to save tokens
const conciergeReplyCache = new Map();
function selectRelevantHotelsForMessage(userMessage, hotels) {
    const lower = userMessage.toLowerCase();
    if (/^(hi|hello|hey|thanks|thank you)\b/i.test(lower) && lower.length < 24) {
        return [];
    }
    if (/whatsapp|payment|cancel|refund|policy/i.test(lower) &&
        !/hotel|stay|room/i.test(lower)) {
        return [];
    }
    const knownLocations = hotels.map((h) => h.location).filter(Boolean);
    const parsed = (0, nlp_search_1.parseNaturalLanguageHotelQuery)(userMessage, knownLocations);
    let candidates = hotels.filter((h) => {
        if (parsed.extractedLocation &&
            !h.location.toLowerCase().includes(parsed.extractedLocation.toLowerCase())) {
            return false;
        }
        if (parsed.maxPrice && h.price > parsed.maxPrice)
            return false;
        if (parsed.minRating && h.rating > 0 && h.rating < parsed.minRating)
            return false;
        return true;
    });
    if (candidates.length === 0) {
        candidates = hotels;
    }
    return candidates
        .map((hotel) => ({
        hotel,
        score: (0, nlp_search_1.computeLocalHybridScore)(userMessage, parsed, hotel),
    }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 4)
        .map((r) => r.hotel);
}
const conciergeChat = async (req, res, next) => {
    try {
        const rawMessage = String(req.body?.message || "").trim();
        const previousInteractionId = req.body?.previousInteractionId
            ? String(req.body.previousInteractionId).slice(0, 120)
            : undefined;
        if (!rawMessage) {
            res.status(400).json({ message: "Message is required" });
            return;
        }
        const userMessage = rawMessage.slice(0, MAX_CONCIERGE_MESSAGE_LEN);
        const lower = userMessage.toLowerCase();
        // 1. Zero-token greeting fast path
        if (/^(hi|hello|hey|good\s+(?:morning|afternoon|evening)|thanks|thank\s+you)\b[!.\s]*$/i.test(lower)) {
            res.status(200).json({
                reply: "Hello! I'm the **StayLux Concierge**. Tell me your destination, budget, or travel vibe — or ask for active promo codes or a city itinerary.",
                provider: "local-fast-path",
                recommendedHotels: [],
            });
            return;
        }
        await (0, seed_hotels_1.ensureExistingHotelsPartnerReady)();
        const [hotelDocs, activeOffers] = await Promise.all([
            Hotel_1.default.find(Hotel_1.PUBLIC_HOTEL_FILTER)
                .select("name location price rating reviews image amenities tags description policies roomTypes")
                .lean(),
            (0, offer_1.findActiveOffers)().catch(() => []),
        ]);
        const hotels = hotelDocs.map(Hotel_1.normalizeHotelDoc);
        const recommendedHotels = selectRelevantHotelsForMessage(userMessage, hotels);
        // 2. Zero-token deterministic fast paths BEFORE invoking Gemini
        if (/promo|discount|coupon|code|offer|deal/i.test(lower) && !/compare|itinerary|plan/i.test(lower)) {
            const offerLines = activeOffers.length > 0
                ? activeOffers
                    .map((o) => `• **${o.code}** — ${o.discountPercent}% off (${o.subtitle || o.title})`)
                    .join("\n")
                : "There are no active promo codes right now—check back on our Offers page soon!";
            res.status(200).json({
                reply: `Here are StayLux's current active promo codes you can apply inside the Booking Dialog:\n${offerLines}`,
                provider: "local-fast-path",
                recommendedHotels: hotels.slice(0, 2),
            });
            return;
        }
        if (/whatsapp|payment|pay\b|card|cancel|refund|policy/i.test(lower) &&
            !/recommend|best|compare|itinerary|hotel in/i.test(lower)) {
            res.status(200).json({
                reply: "StayLux uses Bank Transfer Only through our verified StayLux Admin account (no pay-at-hotel). Submitting a booking holds your room for 12 hours with an `SLX-...` reference—submit your transfer slip via Option 1 (in-app upload in My Bookings) or StayLux Admin WhatsApp. If a wrong slip is uploaded, you have 12 hours to resubmit before automatic cancellation. Paid bookings can be canceled for a bank refund up to 7 days before arrival.",
                provider: "local-fast-path",
                recommendedHotels: [],
            });
            return;
        }
        if (/itinerary|plan|things to do|trip|schedule|days in/i.test(lower)) {
            await (0, destination_1.ensureDefaultDestinations)().catch(() => { });
            const dbDestinations = await Destination_1.default.find({ isActive: true })
                .select("city country filterKey highlights")
                .lean()
                .catch(() => []);
            const matchedDest = dbDestinations.find((d) => lower.includes(String(d.city || "").toLowerCase().split(" ")[0]) ||
                lower.includes(String(d.country || "").toLowerCase()));
            if (matchedDest && matchedDest.highlights?.length > 0) {
                const cityHotels = hotels.filter((h) => h.location
                    .toLowerCase()
                    .includes(matchedDest.city.toLowerCase().split(" ")[0]) ||
                    h.location
                        .toLowerCase()
                        .includes(String(matchedDest.filterKey || "").toLowerCase()));
                res.status(200).json({
                    reply: `Here is our curated luxury **${matchedDest.city}** itinerary:\n\n${matchedDest.highlights
                        .map((line, i) => `• **Day ${i + 1}:** ${line}`)
                        .join("\n")}\n\nRecommended StayLux properties in ${matchedDest.city}:`,
                    provider: "local-fast-path",
                    recommendedHotels: cityHotels.slice(0, 2),
                });
                return;
            }
        }
        // 3. First-turn LRU response cache (0 tokens for repeated starter-chip clicks)
        const cacheKey = !previousInteractionId ? lower.replace(/\s+/g, " ") : "";
        if (cacheKey) {
            const cached = conciergeReplyCache.get(cacheKey);
            if (cached && cached.expiresAt > Date.now()) {
                res.status(200).json({
                    reply: cached.reply,
                    provider: `${cached.provider}-cached`,
                    recommendedHotels: cached.recommendedHotels,
                });
                return;
            }
            if (cached)
                conciergeReplyCache.delete(cacheKey);
        }
        // 4. Adaptive AI Routing: automatically escalate hard questions to Flash, keep normal queries on Lite
        const aiConfig = await (0, gemini_1.resolveEffectiveAiConfig)();
        if ((0, gemini_1.isGeminiConfigured)() && aiConfig.effectiveMode !== "off") {
            try {
                let tier = "standard";
                let tierReason = "minimal-mode";
                if (aiConfig.effectiveMode === "full") {
                    tier = "complex";
                    tierReason = "full-mode";
                }
                else if (aiConfig.effectiveMode === "auto") {
                    const classified = (0, gemini_1.classifyPromptComplexity)(userMessage, Boolean(previousInteractionId));
                    // Conserve budget automatically when >=80% of daily limit is consumed
                    if (classified.tier === "complex" && !aiConfig.conserveBudget) {
                        tier = "complex";
                        tierReason = classified.reason;
                    }
                    else {
                        tier = "standard";
                        tierReason = aiConfig.conserveBudget
                            ? "budget-conserved"
                            : classified.reason;
                    }
                }
                const isComplex = tier === "complex";
                const candidateCount = isComplex ? 6 : 3;
                const topCandidates = (recommendedHotels.length > 0
                    ? recommendedHotels
                    : hotels.slice(0, candidateCount)).slice(0, candidateCount);
                const catalogSummary = topCandidates
                    .map((h) => {
                    const topAm = (h.amenities || [])
                        .slice(0, isComplex ? 6 : 4)
                        .join(", ");
                    const snippet = String(h.description || "").slice(0, isComplex ? 180 : 100);
                    const roomsStr = isComplex && h.roomTypes?.length
                        ? ` | Rooms: ${h.roomTypes
                            .slice(0, 3)
                            .map((r) => `${r.name} ($${r.price})`)
                            .join(", ")}`
                        : "";
                    const cancelStr = isComplex && h.policies?.freeCancellationHours != null
                        ? ` | Cancel: ${h.policies.freeCancellationHours}h`
                        : "";
                    return `- ${h.name} (${h.location}) | $${h.price}/nt | ${h.rating || "New"}★ | ${topAm}${roomsStr}${cancelStr} | ${snippet}`;
                })
                    .join("\n");
                const activeOffersSummary = activeOffers.length > 0
                    ? activeOffers
                        .slice(0, 3)
                        .map((o) => `${o.code} (${o.discountPercent}% off)`)
                        .join(", ")
                    : "";
                const geminiTurn = await (0, gemini_1.runGeminiConciergeTurn)({
                    userMessage,
                    hotelsCatalogSummary: catalogSummary,
                    activeOffersSummary,
                    previousInteractionId,
                    tier,
                });
                if (geminiTurn) {
                    const cards = topCandidates.slice(0, 3);
                    if (cacheKey) {
                        if (conciergeReplyCache.size >= CONCIERGE_CACHE_MAX) {
                            const oldest = conciergeReplyCache.keys().next().value;
                            if (oldest)
                                conciergeReplyCache.delete(oldest);
                        }
                        conciergeReplyCache.set(cacheKey, {
                            reply: geminiTurn.reply,
                            provider: geminiTurn.modelUsed || gemini_1.GEMINI_CHAT_MODEL,
                            recommendedHotels: cards,
                            expiresAt: Date.now() + CONCIERGE_CACHE_TTL_MS,
                        });
                    }
                    res.status(200).json({
                        reply: geminiTurn.reply,
                        interactionId: geminiTurn.interactionId,
                        provider: geminiTurn.modelUsed || gemini_1.GEMINI_CHAT_MODEL,
                        aiTier: tier,
                        aiTierReason: tierReason,
                        recommendedHotels: cards,
                    });
                    return;
                }
            }
            catch (geminiErr) {
                logger_1.default.warn("Gemini concierge fallback triggered:", geminiErr?.message ?? geminiErr);
            }
        }
        // 5. Deterministic local recommendation fallback (0 tokens)
        const knownLocations = hotels.map((h) => h.location).filter(Boolean);
        const parsed = (0, nlp_search_1.parseNaturalLanguageHotelQuery)(userMessage, knownLocations);
        const filterSummary = [
            parsed.extractedLocation ? `in **${parsed.extractedLocation}**` : "",
            parsed.maxPrice ? `under **$${parsed.maxPrice}/night**` : "",
            parsed.minRating ? `rated **${parsed.minRating}★+**` : "",
        ]
            .filter(Boolean)
            .join(" ");
        const topCards = recommendedHotels.slice(0, 3);
        const intro = topCards.length > 0
            ? `I found ${topCards.length} StayLux ${topCards.length === 1 ? "property" : "properties"} ${filterSummary || "matching your preferences"}:\n` +
                topCards
                    .map((h) => `• **${h.name}** (${h.location}) — **$${h.price}/night**, ${h.rating ? `${h.rating}★` : "New"}`)
                    .join("\n")
            : "Let me know your preferred city or budget and I'll recommend the best StayLux hotels!";
        res.status(200).json({
            reply: intro,
            provider: "local-fallback",
            recommendedHotels: topCards,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.conciergeChat = conciergeChat;
