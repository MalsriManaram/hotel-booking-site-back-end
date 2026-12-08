import { Request, Response, NextFunction } from "express";
import Hotel, {
  PUBLIC_HOTEL_FILTER,
  normalizeHotelDoc,
} from "../infrastructure/schemas/Hotel";
import Destination from "../infrastructure/schemas/Destination";
import {
  computeLocalHybridScore,
  parseNaturalLanguageHotelQuery,
} from "./nlp-search";
import {
  GEMINI_CHAT_MODEL,
  classifyPromptComplexity,
  isGeminiConfigured,
  resolveEffectiveAiConfig,
  runGeminiConciergeTurn,
} from "./gemini";
import { findActiveOffers } from "./offer";
import { ensureDefaultDestinations } from "./destination";
import { ensureExistingHotelsPartnerReady } from "../infrastructure/seed-hotels";
import logger from "../infrastructure/logger";

const MAX_CONCIERGE_MESSAGE_LEN = 400;
const CONCIERGE_CACHE_TTL_MS = 15 * 60_000;
const CONCIERGE_CACHE_MAX = 100;

// Caches first-turn AI replies (e.g. starter chips / common questions) to save tokens
const conciergeReplyCache = new Map<
  string,
  { reply: string; provider: string; recommendedHotels: any[]; expiresAt: number }
>();

function selectRelevantHotelsForMessage(
  userMessage: string,
  hotels: any[]
): any[] {
  const lower = userMessage.toLowerCase();
  if (/^(hi|hello|hey|thanks|thank you)\b/i.test(lower) && lower.length < 24) {
    return [];
  }
  if (
    /whatsapp|payment|cancel|refund|policy/i.test(lower) &&
    !/hotel|stay|room/i.test(lower)
  ) {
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
    .slice(0, 4)
    .map((r) => r.hotel);
}

export const conciergeChat = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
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
        reply:
          "Hello! I'm the **StayLux Concierge**. Tell me your destination, budget, or travel vibe — or ask for active promo codes or a city itinerary.",
        provider: "local-fast-path",
        recommendedHotels: [],
      });
      return;
    }

    await ensureExistingHotelsPartnerReady();
    const [hotelDocs, activeOffers] = await Promise.all([
      Hotel.find(PUBLIC_HOTEL_FILTER)
        .select(
          "name location price rating reviews image amenities tags description policies roomTypes"
        )
        .lean(),
      findActiveOffers().catch(() => []),
    ]);
    const hotels = hotelDocs.map(normalizeHotelDoc);
    const recommendedHotels = selectRelevantHotelsForMessage(userMessage, hotels);

    // 2. Zero-token deterministic fast paths BEFORE invoking Gemini
    if (/promo|discount|coupon|code|offer|deal/i.test(lower) && !/compare|itinerary|plan/i.test(lower)) {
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
        provider: "local-fast-path",
        recommendedHotels: hotels.slice(0, 2),
      });
      return;
    }

    if (
      /whatsapp|payment|pay\b|card|cancel|refund|policy/i.test(lower) &&
      !/recommend|best|compare|itinerary|hotel in/i.test(lower)
    ) {
      res.status(200).json({
        reply:
          "StayLux uses Bank Transfer Only through our verified StayLux Admin account (no pay-at-hotel). Submitting a booking holds your room for 12 hours with an `SLX-...` reference—submit your transfer slip via Option 1 (in-app upload in My Bookings) or StayLux Admin WhatsApp. If a wrong slip is uploaded, you have 12 hours to resubmit before automatic cancellation. Paid bookings can be canceled for a bank refund up to 7 days before arrival.",
        provider: "local-fast-path",
        recommendedHotels: [],
      });
      return;
    }

    if (/itinerary|plan|things to do|trip|schedule|days in/i.test(lower)) {
      await ensureDefaultDestinations().catch(() => {});
      const dbDestinations = await Destination.find({ isActive: true })
        .select("city country filterKey highlights")
        .lean()
        .catch(() => []);
      const matchedDest: any = dbDestinations.find(
        (d: any) =>
          lower.includes(String(d.city || "").toLowerCase().split(" ")[0]) ||
          lower.includes(String(d.country || "").toLowerCase())
      );
      if (matchedDest && matchedDest.highlights?.length > 0) {
        const cityHotels = hotels.filter(
          (h) =>
            h.location
              .toLowerCase()
              .includes(matchedDest.city.toLowerCase().split(" ")[0]) ||
            h.location
              .toLowerCase()
              .includes(String(matchedDest.filterKey || "").toLowerCase())
        );
        res.status(200).json({
          reply: `Here is our curated luxury **${matchedDest.city}** itinerary:\n\n${matchedDest.highlights
            .map((line: string, i: number) => `• **Day ${i + 1}:** ${line}`)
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
      if (cached) conciergeReplyCache.delete(cacheKey);
    }

    // 4. Adaptive AI Routing: automatically escalate hard questions to Flash, keep normal queries on Lite
    const aiConfig = await resolveEffectiveAiConfig();
    if (isGeminiConfigured() && aiConfig.effectiveMode !== "off") {
      try {
        let tier: "standard" | "complex" = "standard";
        let tierReason = "minimal-mode";

        if (aiConfig.effectiveMode === "full") {
          tier = "complex";
          tierReason = "full-mode";
        } else if (aiConfig.effectiveMode === "auto") {
          const classified = classifyPromptComplexity(
            userMessage,
            Boolean(previousInteractionId)
          );
          // Conserve budget automatically when >=80% of daily limit is consumed
          if (classified.tier === "complex" && !aiConfig.conserveBudget) {
            tier = "complex";
            tierReason = classified.reason;
          } else {
            tier = "standard";
            tierReason = aiConfig.conserveBudget
              ? "budget-conserved"
              : classified.reason;
          }
        }

        const isComplex = tier === "complex";
        const candidateCount = isComplex ? 6 : 3;
        const topCandidates = (
          recommendedHotels.length > 0
            ? recommendedHotels
            : hotels.slice(0, candidateCount)
        ).slice(0, candidateCount);

        const catalogSummary = topCandidates
          .map((h) => {
            const topAm = (h.amenities || [])
              .slice(0, isComplex ? 6 : 4)
              .join(", ");
            const snippet = String(h.description || "").slice(
              0,
              isComplex ? 180 : 100
            );
            const roomsStr = isComplex && h.roomTypes?.length
              ? ` | Rooms: ${h.roomTypes
                  .slice(0, 3)
                  .map((r: any) => `${r.name} ($${r.price})`)
                  .join(", ")}`
              : "";
            const cancelStr =
              isComplex && h.policies?.freeCancellationHours != null
                ? ` | Cancel: ${h.policies.freeCancellationHours}h`
                : "";
            return `- ${h.name} (${h.location}) | $${h.price}/nt | ${
              h.rating || "New"
            }★ | ${topAm}${roomsStr}${cancelStr} | ${snippet}`;
          })
          .join("\n");

        const activeOffersSummary =
          activeOffers.length > 0
            ? activeOffers
                .slice(0, 3)
                .map((o: any) => `${o.code} (${o.discountPercent}% off)`)
                .join(", ")
            : "";

        const geminiTurn = await runGeminiConciergeTurn({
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
              if (oldest) conciergeReplyCache.delete(oldest);
            }
            conciergeReplyCache.set(cacheKey, {
              reply: geminiTurn.reply,
              provider: geminiTurn.modelUsed || GEMINI_CHAT_MODEL,
              recommendedHotels: cards,
              expiresAt: Date.now() + CONCIERGE_CACHE_TTL_MS,
            });
          }

          res.status(200).json({
            reply: geminiTurn.reply,
            interactionId: geminiTurn.interactionId,
            provider: geminiTurn.modelUsed || GEMINI_CHAT_MODEL,
            aiTier: tier,
            aiTierReason: tierReason,
            recommendedHotels: cards,
          });
          return;
        }
      } catch (geminiErr: any) {
        logger.warn(
          "Gemini concierge fallback triggered:",
          geminiErr?.message ?? geminiErr
        );
      }
    }

    // 5. Deterministic local recommendation fallback (0 tokens)
    const knownLocations = hotels.map((h) => h.location).filter(Boolean);
    const parsed = parseNaturalLanguageHotelQuery(userMessage, knownLocations);
    const filterSummary = [
      parsed.extractedLocation ? `in **${parsed.extractedLocation}**` : "",
      parsed.maxPrice ? `under **$${parsed.maxPrice}/night**` : "",
      parsed.minRating ? `rated **${parsed.minRating}★+**` : "",
    ]
      .filter(Boolean)
      .join(" ");

    const topCards = recommendedHotels.slice(0, 3);
    const intro =
      topCards.length > 0
        ? `I found ${topCards.length} StayLux ${
            topCards.length === 1 ? "property" : "properties"
          } ${filterSummary || "matching your preferences"}:\n` +
          topCards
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
      recommendedHotels: topCards,
    });
  } catch (error) {
    next(error);
  }
};
