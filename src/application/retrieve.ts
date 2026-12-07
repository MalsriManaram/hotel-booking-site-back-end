import { Request, Response, NextFunction } from "express";
import Hotel, {
  PUBLIC_HOTEL_FILTER,
  normalizeHotelDoc,
} from "../infrastructure/schemas/Hotel";
import Booking from "../infrastructure/schemas/Booking";
import RoomBlock from "../infrastructure/schemas/RoomBlock";
import {
  INACTIVE_BOOKING_STATUSES,
  findMatchingRoomType,
  startOfDay,
  toDateKey,
} from "./availability";
import mongoose from "mongoose";
import { HuggingFaceInferenceEmbeddings } from "@langchain/community/embeddings/hf";
import { MongoDBAtlasVectorSearch } from "@langchain/mongodb";
import {
  computeLocalHybridScore,
  parseNaturalLanguageHotelQuery,
} from "./nlp-search";
import { ensureGeminiHotelVectors } from "./embedding";
import {
  embedTextWithGemini,
  isGeminiConfigured,
  resolveEffectiveAiConfig,
  vectorCosineSimilarity,
} from "./gemini";
import { ensureExistingHotelsPartnerReady } from "../infrastructure/seed-hotels";
import logger from "../infrastructure/logger";

const STRUCTURED_FILLER_RE =
  /\b(?:hotel|hotels|stay|stays|room|rooms|in|at|near|under|below|over|above|max|min|with|and|or|a|an|the|for|rated|rating|stars?|usd|dollars?|night|per|free|wifi|wi-fi|pool|spa|restaurant|shuttle|parking|beach|gym|ac|coffee)\b|\$?\d+(?:\.\d+)?\+?/gi;

function hasMeaningfulSemanticVibe(rawText: string, extractedLocation?: string): boolean {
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

export const retrieve = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const {
      query: rawNaturalQuery,
      description,
      rating,
      location,
      price,
      minPrice,
      amenities,
      checkIn,
      checkOut,
      sortBy,
    } = req.query;

    await ensureExistingHotelsPartnerReady();
    const allHotelDocs = await Hotel.find(PUBLIC_HOTEL_FILTER);
    const allHotels = allHotelDocs.map(normalizeHotelDoc);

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

    const hasAnyCriteria = Boolean(
      combinedText || minPrice || amenities || (checkIn && checkOut)
    );

    const knownLocations = allHotels.map((h) => h.location).filter(Boolean);
    const parsed = parseNaturalLanguageHotelQuery(
      String(rawNaturalQuery || description || ""),
      knownLocations
    );

    const effectiveLocation =
      (location && String(location).trim() !== "" && String(location) !== "ALL"
        ? String(location).trim()
        : undefined) || parsed.extractedLocation;

    const effectiveMaxPrice =
      price && Number(price) > 0 ? Number(price) : parsed.maxPrice;
    const effectiveMinPrice =
      minPrice && Number(minPrice) > 0 ? Number(minPrice) : parsed.minPrice;
    const effectiveMinRating =
      rating && Number(rating) > 0 ? Number(rating) : parsed.minRating;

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
    const unavailableHotelIds = new Set<string>();
    if (checkIn && checkOut) {
      const start = startOfDay(String(checkIn));
      const end = startOfDay(String(checkOut));
      if (!isNaN(start.getTime()) && !isNaN(end.getTime()) && end > start) {
        const [overlapping, blocks] = await Promise.all([
          Booking.find({
            status: { $nin: INACTIVE_BOOKING_STATUSES },
            arrivalDate: { $lt: end },
            departureDate: { $gt: start },
          }),
          RoomBlock.find({
            startDate: { $lte: end },
            endDate: { $gte: start },
          }),
        ]);

        const bookingsByHotel = new Map<string, any[]>();
        for (const b of overlapping as any[]) {
          const hid = String(b.hotelId);
          const list = bookingsByHotel.get(hid) || [];
          list.push(b);
          bookingsByHotel.set(hid, list);
        }

        const blocksByHotel = new Map<string, any[]>();
        for (const blk of blocks as any[]) {
          const hid = String(blk.hotelId);
          const list = blocksByHotel.get(hid) || [];
          list.push(blk);
          blocksByHotel.set(hid, list);
        }

        for (const h of allHotels) {
          const hid = String(h._id);
          const rts = (h.roomTypes || []).filter((rt: any) => rt.isActive !== false);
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
            if (total <= 0) continue;

            let categoryFreeAllNights = true;
            const cursor = new Date(start);
            while (cursor < end) {
              const dk = toDateKey(cursor);
              const dayTs = cursor.getTime();
              let used = 0;

              for (const b of hBookings) {
                const matched = findMatchingRoomType(rts, b.roomKey || b.roomType);
                if (!matched || (matched.roomKey || matched.type) !== key) continue;
                const bs = startOfDay(b.arrivalDate).getTime();
                const be = startOfDay(b.departureDate).getTime();
                if (dayTs >= bs && dayTs < be) {
                  used += Math.max(1, Number(b.roomsCount) || 1);
                }
              }

              for (const blk of hBlocks) {
                if ((blk.roomKey || "").toLowerCase() !== key.toLowerCase()) continue;
                const bs = startOfDay(blk.startDate).getTime();
                const be = startOfDay(blk.endDate).getTime();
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
    const aiConfig = await resolveEffectiveAiConfig();
    const hasVibe = hasMeaningfulSemanticVibe(
      semanticText,
      parsed.extractedLocation
    );
    const shouldCallEmbeddings =
      aiConfig.effectiveMode !== "off" &&
      semanticText.length > 0 &&
      (aiConfig.effectiveMode === "full" ||
        (aiConfig.effectiveMode === "auto" && hasVibe) ||
        (aiConfig.effectiveMode === "minimal" &&
          hasVibe &&
          semanticText.length >= 18));

    // Priority 1: Google Gemini API Free Tier Neural Vector Search (cached)
    const vectorScores = new Map<string, number>();
    if (isGeminiConfigured() && shouldCallEmbeddings) {
      try {
        const [queryVec, hotelVecMap] = await Promise.all([
          embedTextWithGemini(combinedText, "RETRIEVAL_QUERY"),
          ensureGeminiHotelVectors(allHotels),
        ]);

        if (queryVec) {
          for (const h of allHotels) {
            const hVec = hotelVecMap.get(String(h._id));
            if (hVec) {
              const sim = vectorCosineSimilarity(queryVec, hVec);
              vectorScores.set(String(h._id), Math.max(0, sim));
            }
          }
        }
      } catch (geminiErr: any) {
        logger.warn(
          "Gemini embedding search fallback triggered:",
          geminiErr?.message ?? geminiErr
        );
      }
    } else if (process.env.HUGGINGFACE_API_KEY && semanticText.length > 0) {
      // Priority 2: Legacy Hugging Face + Atlas Vector Search
      try {
        const embeddingsModel = new HuggingFaceInferenceEmbeddings({
          model: "sentence-transformers/all-MiniLM-L6-v2",
          apiKey: process.env.HUGGINGFACE_API_KEY,
        });
        const vectorIndex = new MongoDBAtlasVectorSearch(embeddingsModel, {
          collection: mongoose.connection.db?.collection("hotelVectors") as any,
          indexName: "vector_index",
        });
        const results = await vectorIndex.similaritySearchWithScore(
          combinedText,
          Math.max(8, allHotels.length)
        );
        for (const [doc, score] of results) {
          if (doc?.metadata?._id) {
            vectorScores.set(String(doc.metadata._id), Number(score) || 0);
          }
        }
      } catch (vecErr: any) {
        logger.warn(
          "HF vector search unavailable, using local hybrid fallback:",
          vecErr?.message ?? vecErr
        );
      }
    }

    const scoredResults = allHotels
      .filter((hotel) => {
        if (unavailableHotelIds.has(String(hotel._id))) return false;
        if (
          effectiveLocation &&
          !hotel.location
            .toLowerCase()
            .includes(effectiveLocation.toLowerCase())
        ) {
          return false;
        }
        if (effectiveMaxPrice && hotel.price > effectiveMaxPrice) return false;
        if (effectiveMinPrice && hotel.price < effectiveMinPrice) return false;
        // Unrated (new) hotels are excluded once a minimum rating is requested
        if (effectiveMinRating && (Number(hotel.rating) || 0) < effectiveMinRating) {
          return false;
        }
        if (requestedAmenities.length > 0) {
          const hotelAmLower = (hotel.amenities || []).map((a: string) =>
            a.toLowerCase()
          );
          const descLower = (hotel.description || "").toLowerCase();
          const hasAll = requestedAmenities.every((reqAm) => {
            const target = reqAm.toLowerCase();
            return (
              hotelAmLower.some(
                (ha: string) => ha.includes(target) || target.includes(ha)
              ) || descLower.includes(target.split(" ")[0])
            );
          });
          if (!hasAll) return false;
        }
        return true;
      })
      .map((hotel) => {
        const localScore = computeLocalHybridScore(combinedText, parsed, hotel);
        const neuralScore = vectorScores.get(String(hotel._id));
        const finalConfidence =
          neuralScore !== undefined
            ? Number((0.7 * neuralScore + 0.3 * localScore).toFixed(4))
            : localScore;
        return {
          hotel,
          confidence: Math.min(0.99, Math.max(0.2, finalConfidence)),
        };
      });

    const sorted = sortHotelResults(
      scoredResults,
      String(sortBy || "ai_match")
    );

    res.status(200).json(sorted);
  } catch (error) {
    next(error);
  }
};

function sortHotelResults(
  items: Array<{ hotel: any; confidence: number }>,
  sortBy: string
) {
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

export { conciergeChat } from "./concierge";
