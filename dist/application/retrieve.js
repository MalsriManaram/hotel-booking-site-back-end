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
exports.conciergeChat = exports.retrieve = void 0;
const Hotel_1 = __importStar(require("../infrastructure/schemas/Hotel"));
const Booking_1 = __importDefault(require("../infrastructure/schemas/Booking"));
const RoomBlock_1 = __importDefault(require("../infrastructure/schemas/RoomBlock"));
const availability_1 = require("./availability");
const mongoose_1 = __importDefault(require("mongoose"));
const hf_1 = require("@langchain/community/embeddings/hf");
const mongodb_1 = require("@langchain/mongodb");
const nlp_search_1 = require("./nlp-search");
const embedding_1 = require("./embedding");
const gemini_1 = require("./gemini");
const seed_hotels_1 = require("../infrastructure/seed-hotels");
const logger_1 = __importDefault(require("../infrastructure/logger"));
const STRUCTURED_FILLER_RE = /\b(?:hotel|hotels|stay|stays|room|rooms|in|at|near|under|below|over|above|max|min|with|and|or|a|an|the|for|rated|rating|stars?|usd|dollars?|night|per|free|wifi|wi-fi|pool|spa|restaurant|shuttle|parking|beach|gym|ac|coffee)\b|\$?\d+(?:\.\d+)?\+?/gi;
function hasMeaningfulSemanticVibe(rawText, extractedLocation) {
    let cleaned = String(rawText || "").toLowerCase();
    if (extractedLocation) {
        for (const part of extractedLocation.toLowerCase().split(/[,\s]+/)) {
            if (part.length >= 3) {
                cleaned = cleaned.replace(new RegExp(`\\b${part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gi"), " ");
            }
        }
    }
    cleaned = cleaned.replace(STRUCTURED_FILLER_RE, " ").replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ").trim();
    return cleaned.length >= 4;
}
const retrieve = async (req, res, next) => {
    try {
        const { query: rawNaturalQuery, description, rating, location, price, minPrice, amenities, checkIn, checkOut, sortBy, } = req.query;
        await (0, seed_hotels_1.ensureExistingHotelsPartnerReady)();
        const allHotelDocs = await Hotel_1.default.find(Hotel_1.PUBLIC_HOTEL_FILTER);
        const allHotels = allHotelDocs.map(Hotel_1.normalizeHotelDoc);
        const combinedText = [
            rawNaturalQuery,
            description,
            location ? `in ${location}` : "",
            price ? `under $${price}` : "",
            rating ? `${rating}+ rating` : "",
        ]
            .filter(Boolean)
            .join(" ")
            .trim();
        const hasAnyCriteria = Boolean(combinedText || minPrice || amenities || (checkIn && checkOut));
        const knownLocations = allHotels.map((h) => h.location).filter(Boolean);
        const parsed = (0, nlp_search_1.parseNaturalLanguageHotelQuery)(String(rawNaturalQuery || description || ""), knownLocations);
        const effectiveLocation = (location && String(location).trim() !== "" && String(location) !== "ALL"
            ? String(location).trim()
            : undefined) || parsed.extractedLocation;
        const effectiveMaxPrice = price && Number(price) > 0 ? Number(price) : parsed.maxPrice;
        const effectiveMinPrice = minPrice && Number(minPrice) > 0 ? Number(minPrice) : parsed.minPrice;
        const effectiveMinRating = rating && Number(rating) > 0 ? Number(rating) : parsed.minRating;
        const requestedAmenities = [
            ...(amenities
                ? String(amenities)
                    .split(",")
                    .map((a) => a.trim())
                    .filter(Boolean)
                : []),
            ...parsed.amenities,
        ];
        // Optional date-range availability filtering (accurate per-night, per-room-category + manual blocks)
        const unavailableHotelIds = new Set();
        if (checkIn && checkOut) {
            const start = (0, availability_1.startOfDay)(String(checkIn));
            const end = (0, availability_1.startOfDay)(String(checkOut));
            if (!isNaN(start.getTime()) && !isNaN(end.getTime()) && end > start) {
                const [overlapping, blocks] = await Promise.all([
                    Booking_1.default.find({
                        status: { $nin: availability_1.INACTIVE_BOOKING_STATUSES },
                        arrivalDate: { $lt: end },
                        departureDate: { $gt: start },
                    }),
                    RoomBlock_1.default.find({
                        startDate: { $lte: end },
                        endDate: { $gte: start },
                    }),
                ]);
                const bookingsByHotel = new Map();
                for (const b of overlapping) {
                    const hid = String(b.hotelId);
                    const list = bookingsByHotel.get(hid) || [];
                    list.push(b);
                    bookingsByHotel.set(hid, list);
                }
                const blocksByHotel = new Map();
                for (const blk of blocks) {
                    const hid = String(blk.hotelId);
                    const list = blocksByHotel.get(hid) || [];
                    list.push(blk);
                    blocksByHotel.set(hid, list);
                }
                for (const h of allHotels) {
                    const hid = String(h._id);
                    const rts = (h.roomTypes || []).filter((rt) => rt.isActive !== false);
                    if (rts.length === 0) {
                        unavailableHotelIds.add(hid);
                        continue;
                    }
                    const hBookings = bookingsByHotel.get(hid) || [];
                    const hBlocks = blocksByHotel.get(hid) || [];
                    let hasAnyAvailableCategory = false;
                    for (const rt of rts) {
                        const key = rt.roomKey || rt.type;
                        const total = Math.max(0, Number(rt.totalRooms) || 0);
                        if (total <= 0)
                            continue;
                        let categoryFreeAllNights = true;
                        const cursor = new Date(start);
                        while (cursor < end) {
                            const dk = (0, availability_1.toDateKey)(cursor);
                            const dayTs = cursor.getTime();
                            let used = 0;
                            for (const b of hBookings) {
                                const matched = (0, availability_1.findMatchingRoomType)(rts, b.roomKey || b.roomType);
                                if (!matched || (matched.roomKey || matched.type) !== key)
                                    continue;
                                const bs = (0, availability_1.startOfDay)(b.arrivalDate).getTime();
                                const be = (0, availability_1.startOfDay)(b.departureDate).getTime();
                                if (dayTs >= bs && dayTs < be) {
                                    used += Math.max(1, Number(b.roomsCount) || 1);
                                }
                            }
                            for (const blk of hBlocks) {
                                if ((blk.roomKey || "").toLowerCase() !== key.toLowerCase())
                                    continue;
                                const bs = (0, availability_1.startOfDay)(blk.startDate).getTime();
                                const be = (0, availability_1.startOfDay)(blk.endDate).getTime();
                                if (dayTs >= bs && dayTs <= be) {
                                    used += Math.max(1, Number(blk.blockedRooms) || 1);
                                }
                            }
                            if (used >= total) {
                                categoryFreeAllNights = false;
                                break;
                            }
                            cursor.setDate(cursor.getDate() + 1);
                            void dk;
                        }
                        if (categoryFreeAllNights) {
                            hasAnyAvailableCategory = true;
                            break;
                        }
                    }
                    if (!hasAnyAvailableCategory) {
                        unavailableHotelIds.add(hid);
                    }
                }
            }
        }
        if (!hasAnyCriteria) {
            const baseResults = allHotels.map((hotel) => ({
                hotel,
                confidence: 1,
            }));
            res.status(200).json(sortHotelResults(baseResults, String(sortBy || "")));
            return;
        }
        // Only run neural vector search when genuine semantic "vibe" words remain
        // (pure structured queries like "Paris under $250" use 0 AI tokens!).
        const semanticText = [rawNaturalQuery, description]
            .filter(Boolean)
            .join(" ")
            .trim();
        const aiConfig = await (0, gemini_1.resolveEffectiveAiConfig)();
        const hasVibe = hasMeaningfulSemanticVibe(semanticText, parsed.extractedLocation);
        const shouldCallEmbeddings = aiConfig.effectiveMode !== "off" &&
            semanticText.length > 0 &&
            (aiConfig.effectiveMode === "full" ||
                (aiConfig.effectiveMode === "auto" && hasVibe) ||
                (aiConfig.effectiveMode === "minimal" &&
                    hasVibe &&
                    semanticText.length >= 18));
        // Priority 1: Google Gemini API Free Tier Neural Vector Search (cached)
        const vectorScores = new Map();
        if ((0, gemini_1.isGeminiConfigured)() && shouldCallEmbeddings) {
            try {
                const [queryVec, hotelVecMap] = await Promise.all([
                    (0, gemini_1.embedTextWithGemini)(combinedText, "RETRIEVAL_QUERY"),
                    (0, embedding_1.ensureGeminiHotelVectors)(allHotels),
                ]);
                if (queryVec) {
                    for (const h of allHotels) {
                        const hVec = hotelVecMap.get(String(h._id));
                        if (hVec) {
                            const sim = (0, gemini_1.vectorCosineSimilarity)(queryVec, hVec);
                            vectorScores.set(String(h._id), Math.max(0, sim));
                        }
                    }
                }
            }
            catch (geminiErr) {
                logger_1.default.warn("Gemini embedding search fallback triggered:", geminiErr?.message ?? geminiErr);
            }
        }
        else if (process.env.HUGGINGFACE_API_KEY && semanticText.length > 0) {
            // Priority 2: Legacy Hugging Face + Atlas Vector Search
            try {
                const embeddingsModel = new hf_1.HuggingFaceInferenceEmbeddings({
                    model: "sentence-transformers/all-MiniLM-L6-v2",
                    apiKey: process.env.HUGGINGFACE_API_KEY,
                });
                const vectorIndex = new mongodb_1.MongoDBAtlasVectorSearch(embeddingsModel, {
                    collection: mongoose_1.default.connection.db?.collection("hotelVectors"),
                    indexName: "vector_index",
                });
                const results = await vectorIndex.similaritySearchWithScore(combinedText, Math.max(8, allHotels.length));
                for (const [doc, score] of results) {
                    if (doc?.metadata?._id) {
                        vectorScores.set(String(doc.metadata._id), Number(score) || 0);
                    }
                }
            }
            catch (vecErr) {
                logger_1.default.warn("HF vector search unavailable, using local hybrid fallback:", vecErr?.message ?? vecErr);
            }
        }
        const scoredResults = allHotels
            .filter((hotel) => {
            if (unavailableHotelIds.has(String(hotel._id)))
                return false;
            if (effectiveLocation &&
                !hotel.location
                    .toLowerCase()
                    .includes(effectiveLocation.toLowerCase())) {
                return false;
            }
            if (effectiveMaxPrice && hotel.price > effectiveMaxPrice)
                return false;
            if (effectiveMinPrice && hotel.price < effectiveMinPrice)
                return false;
            // Unrated (new) hotels are excluded once a minimum rating is requested
            if (effectiveMinRating && (Number(hotel.rating) || 0) < effectiveMinRating) {
                return false;
            }
            if (requestedAmenities.length > 0) {
                const hotelAmLower = (hotel.amenities || []).map((a) => a.toLowerCase());
                const descLower = (hotel.description || "").toLowerCase();
                const hasAll = requestedAmenities.every((reqAm) => {
                    const target = reqAm.toLowerCase();
                    return (hotelAmLower.some((ha) => ha.includes(target) || target.includes(ha)) || descLower.includes(target.split(" ")[0]));
                });
                if (!hasAll)
                    return false;
            }
            return true;
        })
            .map((hotel) => {
            const localScore = (0, nlp_search_1.computeLocalHybridScore)(combinedText, parsed, hotel);
            const neuralScore = vectorScores.get(String(hotel._id));
            const finalConfidence = neuralScore !== undefined
                ? Number((0.7 * neuralScore + 0.3 * localScore).toFixed(4))
                : localScore;
            return {
                hotel,
                confidence: Math.min(0.99, Math.max(0.2, finalConfidence)),
            };
        });
        const sorted = sortHotelResults(scoredResults, String(sortBy || "ai_match"));
        res.status(200).json(sorted);
    }
    catch (error) {
        next(error);
    }
};
exports.retrieve = retrieve;
function sortHotelResults(items, sortBy) {
    const copy = [...items];
    switch (sortBy) {
        case "price_asc":
            return copy.sort((a, b) => (a.hotel.price || 0) - (b.hotel.price || 0));
        case "price_desc":
            return copy.sort((a, b) => (b.hotel.price || 0) - (a.hotel.price || 0));
        case "rating_desc":
            return copy.sort((a, b) => (b.hotel.rating || 0) - (a.hotel.rating || 0));
        case "ai_match":
        default:
            return copy.sort((a, b) => b.confidence - a.confidence);
    }
}
var concierge_1 = require("./concierge");
Object.defineProperty(exports, "conciergeChat", { enumerable: true, get: function () { return concierge_1.conciergeChat; } });
