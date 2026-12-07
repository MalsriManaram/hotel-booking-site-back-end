import { GoogleGenAI } from "@google/genai";
import {
  getCachedPlatformSettings,
  PlatformAiMode,
} from "../infrastructure/schemas/PlatformSettings";

export const GEMINI_LITE_MODEL = "gemini-3.5-flash-lite";
export const GEMINI_FLASH_MODEL = "gemini-3.8-flash";
export const GEMINI_CHAT_MODELS = [
  GEMINI_LITE_MODEL,
  GEMINI_FLASH_MODEL,
] as const;

export const GEMINI_CHAT_MODEL = GEMINI_LITE_MODEL;
export const GEMINI_EMBEDDING_MODEL = "gemini-embedding-001";
export const GEMINI_EMBEDDING_DIM = 768;

const GEMINI_TIMEOUT_MS = 10_000;
const QUERY_EMBED_CACHE_TTL_MS = 30 * 60_000;
const QUERY_EMBED_CACHE_MAX = 250;

export type AiMode = PlatformAiMode;
export type AiComplexityTier = "standard" | "complex";

// Daily UTC call budget tracker (guards against accidental token/quota spikes)
interface DailyUsageState {
  dateUtc: string;
  callsToday: number;
  liteCallsToday: number;
  flashCallsToday: number;
  embeddingCallsToday: number;
}

const todayUtcKey = () => new Date().toISOString().slice(0, 10);

let dailyUsage: DailyUsageState = {
  dateUtc: todayUtcKey(),
  callsToday: 0,
  liteCallsToday: 0,
  flashCallsToday: 0,
  embeddingCallsToday: 0,
};

function syncUsageDay() {
  const today = todayUtcKey();
  if (dailyUsage.dateUtc !== today) {
    dailyUsage = {
      dateUtc: today,
      callsToday: 0,
      liteCallsToday: 0,
      flashCallsToday: 0,
      embeddingCallsToday: 0,
    };
  }
}

function recordAiCall(kind: "lite" | "flash" | "embedding") {
  syncUsageDay();
  dailyUsage.callsToday += 1;
  if (kind === "lite") dailyUsage.liteCallsToday += 1;
  else if (kind === "flash") dailyUsage.flashCallsToday += 1;
  else dailyUsage.embeddingCallsToday += 1;
}

export function getDailyAiUsage(dailyLimit = 200) {
  syncUsageDay();
  const limit = Math.max(0, Number(dailyLimit) || 0);
  const remainingCalls =
    limit > 0 ? Math.max(0, limit - dailyUsage.callsToday) : null;
  const budgetPercent =
    limit > 0 ? Math.min(100, Math.round((dailyUsage.callsToday / limit) * 100)) : 0;
  return {
    ...dailyUsage,
    dailyLimit: limit,
    remainingCalls,
    budgetPercent,
    conserveBudget: limit > 0 && dailyUsage.callsToday >= Math.floor(limit * 0.8),
    budgetExhausted: limit > 0 && dailyUsage.callsToday >= limit,
  };
}

function parseEnvAiMode(): AiMode | null {
  const raw = String(process.env.AI_MODE || "").trim().toLowerCase();
  if (!raw) return null;
  if (raw === "off" || raw === "disabled" || raw === "false") return "off";
  if (raw === "minimal") return "minimal";
  if (raw === "full") return "full";
  if (raw === "auto") return "auto";
  return null;
}

export function getAiMode(): AiMode {
  return parseEnvAiMode() || "auto";
}

export async function resolveEffectiveAiConfig(): Promise<{
  configuredMode: AiMode;
  effectiveMode: AiMode;
  dailyAiCallLimit: number;
  conserveBudget: boolean;
  budgetExhausted: boolean;
  usage: ReturnType<typeof getDailyAiUsage>;
}> {
  const envOverride = parseEnvAiMode();
  let dbSettings = { aiMode: "auto" as AiMode, dailyAiCallLimit: 200 };
  try {
    dbSettings = await getCachedPlatformSettings();
  } catch {
    // Fallback to env/default if DB settings unavailable
  }

  // Admin DB setting takes precedence unless AI_MODE=off hard-kills via env
  const configuredMode: AiMode =
    envOverride === "off" ? "off" : dbSettings.aiMode || envOverride || "auto";
  const usage = getDailyAiUsage(dbSettings.dailyAiCallLimit);

  const effectiveMode: AiMode =
    configuredMode === "off" || usage.budgetExhausted ? "off" : configuredMode;

  return {
    configuredMode,
    effectiveMode,
    dailyAiCallLimit: dbSettings.dailyAiCallLimit,
    conserveBudget: usage.conserveBudget,
    budgetExhausted: usage.budgetExhausted,
    usage,
  };
}

/**
 * Zero-token local complexity classifier used in "auto" mode:
 * - Simple/normal recommendations -> "standard" (Lite model, compact context, <=180 tokens)
 * - Comparisons, custom multi-day plans, multi-constraint reasoning -> "complex" (Flash model, richer context, <=360 tokens)
 */
export function classifyPromptComplexity(
  message: string,
  hasConversationHistory = false
): { tier: AiComplexityTier; reason: string } {
  const text = String(message || "").trim();
  const lower = text.toLowerCase();

  // 1. Comparison or trade-off reasoning
  if (
    /\b(?:compare|comparison|versus|vs\.?|difference between|pros and cons|which is better|better option|trade-?off|rank|breakdown)\b/i.test(
      lower
    )
  ) {
    return { tier: "complex", reason: "multi-property comparison" };
  }

  // 2. Multi-day / custom trip / occasion planning
  if (
    /\b(?:itinerary|schedule|day[\s-]by[\s-]day|\d+[\s-]?days?|week[\s-]?long|honeymoon plan|anniversary trip|family trip|road trip|multi[\s-]?city|budget breakdown|suggest a plan)\b/i.test(
      lower
    )
  ) {
    return { tier: "complex", reason: "trip planning" };
  }

  // 3. Multi-constraint reasoning (3+ constraints combined in one prompt)
  let constraintHits = 0;
  if (/\$|\bunder\b|\bbelow\b|\bbudget\b|\bcheap\b|\baffordable\b|\bluxury\b/i.test(lower))
    constraintHits += 1;
  if (/\b(?:family|kids|children|couple|honeymoon|solo|group|business|adults?)\b/i.test(lower))
    constraintHits += 1;
  if (/\b(?:pool|spa|beach|wifi|wi-fi|restaurant|shuttle|gym|parking|view|balcony|breakfast|suite|villa)\b/i.test(lower))
    constraintHits += 1;
  if (/\b(?:january|february|march|april|may|june|july|august|september|october|november|december|summer|winter|weekend|nights?|check[\s-]?in)\b/i.test(lower))
    constraintHits += 1;
  if (/\b(?:quiet|romantic|modern|historic|cultural|central|waterfront|peaceful)\b/i.test(lower))
    constraintHits += 1;

  if (constraintHits >= 3) {
    return { tier: "complex", reason: "multi-constraint query" };
  }

  // 4. Long multi-part question or detailed follow-up
  const questionMarks = (text.match(/\?/g) || []).length;
  if (text.length >= 115 || questionMarks >= 2) {
    return { tier: "complex", reason: "detailed multi-part question" };
  }
  if (hasConversationHistory && text.length >= 65) {
    return { tier: "complex", reason: "multi-turn follow-up" };
  }

  return { tier: "standard", reason: "concise recommendation" };
}

let cachedClient: GoogleGenAI | null = null;
let cachedApiKey = "";

const queryEmbeddingCache = new Map<
  string,
  { vector: number[]; expiresAt: number }
>();

export function getGeminiApiKey(): string {
  return (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim();
}

export function isGeminiConfigured(): boolean {
  if (parseEnvAiMode() === "off") return false;
  return getGeminiApiKey().length > 0;
}

export function getGeminiClient(): GoogleGenAI | null {
  if (!isGeminiConfigured()) return null;
  const apiKey = getGeminiApiKey();
  if (!apiKey) return null;

  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedClient = new GoogleGenAI({ apiKey });
    cachedApiKey = apiKey;
  }
  return cachedClient;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs = GEMINI_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Gemini request timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

function isNonRetryableGeminiError(err: any): boolean {
  const status = Number(err?.status || err?.statusCode || err?.code);
  if ([400, 401, 403, 429].includes(status)) return true;
  const msg = String(err?.message || "").toLowerCase();
  return (
    msg.includes("quota") ||
    msg.includes("rate limit") ||
    msg.includes("resource_exhausted") ||
    msg.includes("api key")
  );
}

export function normalizeVectorL2(values?: number[]): number[] | null {
  if (!values || values.length === 0) return null;
  let normSq = 0;
  for (let i = 0; i < values.length; i++) {
    normSq += values[i] * values[i];
  }
  if (normSq === 0) return values;
  const invNorm = 1 / Math.sqrt(normSq);
  return values.map((v) => v * invNorm);
}

export function vectorCosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  if (magA === 0 || magB === 0) return 0;
  return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}

export async function embedTextWithGemini(
  text: string,
  taskType: "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY" = "RETRIEVAL_QUERY",
  title?: string
): Promise<number[] | null> {
  const client = getGeminiClient();
  const trimmed = String(text || "").trim().slice(0, 600);
  if (!client || !trimmed) return null;

  // Serve repeated search queries from 30-minute LRU cache (0 tokens)
  const cacheKey =
    taskType === "RETRIEVAL_QUERY" ? trimmed.toLowerCase() : "";
  if (cacheKey) {
    const cached = queryEmbeddingCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.vector;
    }
    if (cached) queryEmbeddingCache.delete(cacheKey);
  }

  recordAiCall("embedding");
  const response = await withTimeout(
    client.models.embedContent({
      model: GEMINI_EMBEDDING_MODEL,
      contents: trimmed,
      config: {
        taskType,
        outputDimensionality: GEMINI_EMBEDDING_DIM,
        ...(taskType === "RETRIEVAL_DOCUMENT" && title ? { title } : {}),
      },
    })
  );

  const normalized = normalizeVectorL2(response.embeddings?.[0]?.values);
  if (cacheKey && normalized) {
    if (queryEmbeddingCache.size >= QUERY_EMBED_CACHE_MAX) {
      const oldestKey = queryEmbeddingCache.keys().next().value;
      if (oldestKey) queryEmbeddingCache.delete(oldestKey);
    }
    queryEmbeddingCache.set(cacheKey, {
      vector: normalized,
      expiresAt: Date.now() + QUERY_EMBED_CACHE_TTL_MS,
    });
  }
  return normalized;
}

export async function embedDocumentsBatchWithGemini(
  texts: string[]
): Promise<Array<number[] | null>> {
  const client = getGeminiClient();
  if (!client || texts.length === 0) return [];

  recordAiCall("embedding");
  const trimmed = texts.map((t) => String(t || "").slice(0, 600));
  const response = await withTimeout(
    client.models.embedContent({
      model: GEMINI_EMBEDDING_MODEL,
      contents: trimmed,
      config: {
        taskType: "RETRIEVAL_DOCUMENT",
        outputDimensionality: GEMINI_EMBEDDING_DIM,
      },
    }),
    15_000
  );

  const list = response.embeddings || [];
  return trimmed.map((_, idx) => normalizeVectorL2(list[idx]?.values));
}

async function createInteractionWithFailover(params: {
  system_instruction: string;
  input: string;
  previous_interaction_id?: string;
  store?: boolean;
  maxOutputTokens?: number;
  tier?: AiComplexityTier;
}): Promise<{ text: string; interactionId?: string; modelUsed: string } | null> {
  const client = getGeminiClient();
  if (!client) return null;

  const preferred = process.env.GEMINI_MODEL?.trim();
  const tierOrdered =
    params.tier === "complex"
      ? [GEMINI_FLASH_MODEL, GEMINI_LITE_MODEL]
      : [GEMINI_LITE_MODEL, GEMINI_FLASH_MODEL];

  const candidates = (
    preferred
      ? [preferred, ...tierOrdered.filter((m) => m !== preferred)]
      : tierOrdered
  ).slice(0, 2);

  const generationConfig: Record<string, unknown> = {
    max_output_tokens: params.maxOutputTokens ?? 200,
    temperature: 0.4,
  };

  let lastError: any = null;
  for (const modelName of candidates) {
    try {
      recordAiCall(modelName.includes("lite") ? "lite" : "flash");
      const interaction = await withTimeout(
        client.interactions.create({
          model: modelName as any,
          system_instruction: params.system_instruction,
          input: params.input,
          generation_config: generationConfig,
          ...(params.store !== undefined ? { store: params.store } : {}),
          ...(params.previous_interaction_id
            ? { previous_interaction_id: params.previous_interaction_id }
            : {}),
        } as any)
      );

      const text = (interaction.output_text || "").trim();
      if (text) {
        return {
          text,
          interactionId: interaction.id,
          modelUsed: modelName,
        };
      }
    } catch (err: any) {
      lastError = err;

      if (isNonRetryableGeminiError(err)) {
        break;
      }

      if (params.previous_interaction_id) {
        try {
          recordAiCall(modelName.includes("lite") ? "lite" : "flash");
          const retryStateless = await withTimeout(
            client.interactions.create({
              model: modelName as any,
              system_instruction: params.system_instruction,
              input: params.input,
              generation_config: generationConfig,
            } as any)
          );
          const retryText = (retryStateless.output_text || "").trim();
          if (retryText) {
            return {
              text: retryText,
              interactionId: retryStateless.id,
              modelUsed: modelName,
            };
          }
        } catch (innerErr) {
          lastError = innerErr;
          if (isNonRetryableGeminiError(innerErr)) break;
        }
      }
    }
  }

  if (lastError) {
    throw lastError;
  }
  return null;
}

export async function runGeminiConciergeTurn(params: {
  userMessage: string;
  hotelsCatalogSummary: string;
  activeOffersSummary?: string;
  previousInteractionId?: string;
  tier?: AiComplexityTier;
}): Promise<{ reply: string; interactionId?: string; modelUsed: string } | null> {
  const isComplex = params.tier === "complex";
  const systemInstruction = [
    "You are StayLux Concierge. Recommend ONLY hotels from MATCHED HOTELS below; never invent hotels.",
    params.activeOffersSummary
      ? `Active promos: ${params.activeOffersSummary}`
      : "",
    "Booking: Bank transfer only to StayLux Admin (12h room hold, SLX ref, manual Admin verification, 7-day refund policy; never promise pay-at-hotel or direct hotel contact).",
    isComplex
      ? "Provide a clear, structured comparison or itinerary in <=180 words. Bold hotel names & prices."
      : "Reply warmly in <=95 words. Bold hotel names & prices.",
    "MATCHED HOTELS:",
    params.hotelsCatalogSummary,
  ]
    .filter(Boolean)
    .join("\n");

  const result = await createInteractionWithFailover({
    system_instruction: systemInstruction,
    input: params.userMessage.slice(0, 400),
    previous_interaction_id: params.previousInteractionId,
    maxOutputTokens: isComplex ? 360 : 180,
    tier: params.tier || "standard",
  });

  if (!result) return null;

  return {
    reply: result.text,
    interactionId: result.interactionId,
    modelUsed: result.modelUsed,
  };
}

// Bounded in-memory L1 review summary cache (L2 persisted on Hotel doc in MongoDB)
const reviewSummaryCache = new Map<string, string>();
const REVIEW_CACHE_MAX = 200;

export async function summarizeReviewsWithGemini(params: {
  cacheKey: string;
  hotelName: string;
  reviewsText: string;
}): Promise<string | null> {
  const cached = reviewSummaryCache.get(params.cacheKey);
  if (cached) return cached;

  if (!params.reviewsText.trim()) return null;

  const result = await createInteractionWithFailover({
    store: false,
    maxOutputTokens: 90,
    tier: "standard",
    system_instruction:
      "Summarize guest reviews in 2 concise sentences (<=45 words). Mention top praise and best traveler fit. Plain text only.",
    input: `${params.hotelName}:\n${params.reviewsText.slice(0, 1800)}`,
  });

  if (result?.text) {
    if (reviewSummaryCache.size >= REVIEW_CACHE_MAX) {
      const oldest = reviewSummaryCache.keys().next().value;
      if (oldest) reviewSummaryCache.delete(oldest);
    }
    reviewSummaryCache.set(params.cacheKey, result.text);
    return result.text;
  }
  return null;
}
