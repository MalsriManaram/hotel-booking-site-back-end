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
  GEMINI_CHAT_MODEL,
  isGeminiConfigured,
  runGeminiConciergeTurn,
  vectorCosineSimilarity,
} from "./gemini";
import { findActiveOffers } from "./offer";
import Destination from "../infrastructure/schemas/Destination";
import { ensureDefaultDestinations } from "./destination";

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

    // Only run neural vector search when the guest typed free text.
    // Pure filter changes (price, rating, location) skip the embedding call.
    const semanticText = [rawNaturalQuery, description]
      .filter(Boolean)
      .join(" ")
      .trim();

    // Priority 1: Google Gemini API Free Tier Neural Vector Search (gemini-embedding-001)
    const vectorScores = new Map<string, number>();
    if (isGeminiConfigured() && semanticText.length > 0) {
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
        console.warn(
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
        console.warn(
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

const CITY_ITINERARIES: Record<string, string[]> = {
  paris: [
    "Day 1: Morning stroll in Montmartre & Sacré-Cœur, afternoon Louvre Museum tour, sunset Seine River cruise.",
    "Day 2: Eiffel Tower summit visit, lunch in Le Marais, luxury shopping along Champs-Élysées.",
    "Day 3: Café breakfast in Saint-Germain, Musée d'Orsay, farewell gourmet French dinner.",
  ],
  sydney: [
    "Day 1: Sydney Opera House architectural tour, Circular Quay waterfront lunch, The Rocks evening walk.",
    "Day 2: Bondi to Coogee coastal cliff walk, beachside seafood dining, Darling Harbour sunset.",
    "Day 3: Ferry to Manly Beach, Royal Botanic Garden stroll, rooftop cocktails overlooking the Harbour Bridge.",
  ],
  tokyo: [
    "Day 1: Senso-ji Temple in Asakusa, Meiji Shrine & Harajuku, evening neon walk at Shibuya Crossing.",
    "Day 2: Tsukiji Outer Market sushi breakfast, Imperial Palace East Gardens, Tokyo Tower skyline views.",
    "Day 3: Ginza boutique shopping, teamLab digital art experience, izakaya tasting in Shinjuku.",
  ],
  kyoto: [
    "Day 1: Sunrise at Fushimi Inari Taisha torii gates, traditional matcha ceremony in Gion.",
    "Day 2: Arashiyama Bamboo Grove, Tenryu-ji Zen garden, Kinkaku-ji Golden Pavilion.",
    "Day 3: Philosopher's Path canal walk, Nishiki Market tasting, tranquil ryokan-style dinner.",
  ],
  rome: [
    "Day 1: Colosseum & Roman Forum early-access tour, sunset gelato at Piazza Navona & Pantheon.",
    "Day 2: Vatican Museums, Sistine Chapel & St. Peter's Basilica, evening trattoria in Trastevere.",
    "Day 3: Trevi Fountain morning toss, Spanish Steps & Via Condotti boutiques, Villa Borghese gardens.",
  ],
  milan: [
    "Day 1: Milan Cathedral (Duomo) rooftop terraces, Galleria Vittorio Emanuele II luxury arcade.",
    "Day 2: Da Vinci's Last Supper at Santa Maria delle Grazie, Brera Design District & Pinacoteca.",
    "Day 3: Quadrilatero della Moda fashion walk, sunset aperitivo along the Navigli canals.",
  ],
};

function selectRelevantHotelsForMessage(
  userMessage: string,
  hotels: any[]
): any[] {
  const lower = userMessage.toLowerCase();
  if (/^(hi|hello|hey|thanks|thank you)\b/i.test(lower) && lower.length < 20) {
    return [];
  }
  if (/whatsapp|payment|cancel|refund|policy/i.test(lower) && !/hotel|stay|room/i.test(lower)) {
    return [];
  }

  const knownLocations = hotels.map((h) => h.location).filter(Boolean);
  const parsed = parseNaturalLanguageHotelQuery(userMessage, knownLocations);

  let candidates = hotels.filter((h) => {
    if (
      parsed.extractedLocation &&
      !h.location.toLowerCase().includes(parsed.extractedLocation.toLowerCase())
    ) {
      return false;
    }
    if (parsed.maxPrice && h.price > parsed.maxPrice) return false;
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
      score: computeLocalHybridScore(userMessage, parsed, hotel),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((r) => r.hotel);
}

// Conversational AI Concierge powered by Google Gemini Free Tier (gemini-3.8-flash Interactions API)
// with automatic zero-key fallback if GEMINI_API_KEY is not yet set
export const conciergeChat = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const userMessage = String(req.body?.message || "").trim();
    const previousInteractionId = req.body?.previousInteractionId
      ? String(req.body.previousInteractionId)
      : undefined;

    if (!userMessage) {
      res.status(400).json({ message: "Message is required" });
      return;
    }

    const [hotelDocs, activeOffers] = await Promise.all([
      Hotel.find(PUBLIC_HOTEL_FILTER),
      findActiveOffers().catch(() => []),
    ]);
    const hotels = hotelDocs.map(normalizeHotelDoc);
    const recommendedHotels = selectRelevantHotelsForMessage(userMessage, hotels);

    const activeOffersSummary =
      activeOffers.length > 0
        ? activeOffers
            .map(
              (o: any) =>
                `${o.code} (${o.discountPercent}% off${
                  o.minNights > 1 ? `, ${o.minNights}+ nights` : ""
                }${
                  o.allowedRoomTypes?.length
                    ? `, ${o.allowedRoomTypes.join("/")} rooms`
                    : ""
                })`
            )
            .join(", ")
        : "No active promo codes at the moment.";

    // Priority 1: Google Gemini Free Tier (gemini-3.8-flash via Interactions API)
    if (isGeminiConfigured()) {
      try {
        const catalogSummary = hotels
          .map(
            (h) =>
              `- ${h.name} (${h.location}): Base $${h.price}/night, Rating ${
                h.rating || "New"
              }★ (${h.reviews || 0} reviews), Tags: [${(h.tags || []).join(
                ", "
              )}], Amenities: [${(h.amenities || []).join(", ")}]. ${
                h.description
              }`
          )
          .join("\n");

        const geminiTurn = await runGeminiConciergeTurn({
          userMessage,
          hotelsCatalogSummary: catalogSummary,
          activeOffersSummary,
          previousInteractionId,
        });

        if (geminiTurn) {
          res.status(200).json({
            reply: geminiTurn.reply,
            interactionId: geminiTurn.interactionId,
            provider: geminiTurn.modelUsed || GEMINI_CHAT_MODEL,
            recommendedHotels,
          });
          return;
        }
      } catch (geminiErr: any) {
        console.warn(
          "Gemini concierge fallback triggered:",
          geminiErr?.message ?? geminiErr
        );
      }
    }

    // Priority 2: Built-in Zero-Key Fallback Advisor
    const lower = userMessage.toLowerCase();
    const knownLocations = hotels.map((h) => h.location).filter(Boolean);
    const parsed = parseNaturalLanguageHotelQuery(userMessage, knownLocations);

    if (/promo|discount|coupon|code|offer|deal/i.test(lower)) {
      const offerLines =
        activeOffers.length > 0
          ? activeOffers
              .map(
                (o: any) =>
                  `• **${o.code}** — ${o.discountPercent}% off (${o.subtitle || o.title})`
              )
              .join("\n")
          : "There are no active promo codes right now—check back on our Offers page soon!";
      res.status(200).json({
        reply: `Here are StayLux's current active promo codes you can apply inside the Booking Dialog:\n${offerLines}`,
        provider: "local-fallback",
        recommendedHotels: hotels.slice(0, 2),
      });
      return;
    }

    if (/whatsapp|payment|pay|card|cancel|refund|policy/i.test(lower)) {
      res.status(200).json({
        reply:
          "StayLux uses our **Instant WhatsApp Store Checkout** and **Pay at Property** options—no upfront credit card required! Your room dates are reserved with a `SLX-...` reference, and most properties offer **free cancellation up to 48 hours** before check-in.",
        provider: "local-fallback",
        recommendedHotels: [],
      });
      return;
    }

    if (/itinerary|plan|things to do|trip|schedule|days in/i.test(lower)) {
      await ensureDefaultDestinations().catch(() => {});
      const dbDestinations = await Destination.find({ isActive: true }).catch(() => []);
      const matchedDest = dbDestinations.find(
        (d: any) =>
          lower.includes(d.city.toLowerCase().split(" ")[0]) ||
          lower.includes(d.country.toLowerCase())
      );
      if (matchedDest && matchedDest.highlights?.length > 0) {
        const cityHotels = hotels.filter(
          (h) =>
            h.location.toLowerCase().includes(matchedDest.city.toLowerCase().split(" ")[0]) ||
            h.location.toLowerCase().includes(matchedDest.filterKey.toLowerCase())
        );
        res.status(200).json({
          reply: `Here is our curated luxury **${matchedDest.city}** itinerary:\n\n${matchedDest.highlights
            .map((line: string, i: number) => `• **Day ${i + 1}:** ${line}`)
            .join("\n")}\n\nRecommended StayLux properties in ${matchedDest.city}:`,
          provider: "local-fallback",
          recommendedHotels: cityHotels.slice(0, 2),
        });
        return;
      }

      const matchedCity = Object.keys(CITY_ITINERARIES).find((city) =>
        lower.includes(city)
      );
      if (matchedCity) {
        const cityHotels = hotels.filter((h) =>
          h.location.toLowerCase().includes(matchedCity)
        );
        const cityTitle =
          matchedCity.charAt(0).toUpperCase() + matchedCity.slice(1);
        res.status(200).json({
          reply: `Here is a curated 3-day luxury **${cityTitle}** itinerary:\n\n${CITY_ITINERARIES[
            matchedCity
          ]
            .map((line) => `• ${line}`)
            .join("\n")}\n\nRecommended StayLux properties in ${cityTitle}:`,
          provider: "local-fallback",
          recommendedHotels: cityHotels.slice(0, 2),
        });
        return;
      }
    }

    const filterSummary = [
      parsed.extractedLocation ? `in **${parsed.extractedLocation}**` : "",
      parsed.maxPrice ? `under **$${parsed.maxPrice}/night**` : "",
      parsed.minRating ? `rated **${parsed.minRating}★+**` : "",
    ]
      .filter(Boolean)
      .join(" ");

    const intro =
      recommendedHotels.length > 0
        ? `I found ${recommendedHotels.length} StayLux ${
            recommendedHotels.length === 1 ? "property" : "properties"
          } ${filterSummary || "matching your preferences"}:\n` +
          recommendedHotels
            .map(
              (h) =>
                `• **${h.name}** (${h.location}) — **$${h.price}/night**, ${
                  h.rating ? `${h.rating}★` : "New"
                }`
            )
            .join("\n")
        : "Let me know your preferred city or budget and I'll recommend the best StayLux hotels!";

    res.status(200).json({
      reply: intro,
      provider: "local-fallback",
      recommendedHotels,
    });
  } catch (error) {
    next(error);
  }
};
