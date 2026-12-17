/**
 * Credit pricing for AI rate limits (issue #211).
 *
 * Rate limits are metered in CREDITS, not raw tokens: each model has an
 * input/output multiplier where $0.28 per million tokens = 1x, so expensive
 * models drain a user's budget faster and cheap models (DeepSeek, MiMo) get
 * roughly double the headroom of the old flat token counter.
 *
 *   credits = (prompt_tokens × mult_in) + (completion_tokens × mult_out)
 *
 * The AiUsage audit log also stores the derived USD cost (credits × $0.28/M)
 * per call in its `cost` column.
 */

/** $ per million tokens that defines the 1x multiplier. */
export const CREDIT_BASE_USD_PER_MILLION = 0.28;

interface ModelMultipliers {
  input: number;
  output: number;
}

// Multipliers per live OpenRouter pricing ($0.28/M = 1x). Models not listed here
// bill at 1x/1x (identical to the old raw-token accounting).
const MODEL_MULTIPLIERS: Record<string, ModelMultipliers> = {
  // $0.12/M in, $0.48/M out — Marv's model, text and images alike. The leading
  // `~` is part of the id. It is an alias OpenRouter re-points at the newest
  // DeepSeek Flash, served by ~50 endpoints spanning $0.02-$0.80 in and
  // $0.20-$3.20 out, so there is no single true rate; pegged to the top of the
  // band Marv's routing was measured landing on. Re-check when the alias moves.
  '~deepseek/deepseek-flash-latest': { input: 0.43, output: 1.71 },
  // $0.15/M in, $0.50/M out. Any promotional/sale rate OpenRouter is running is
  // deliberately NOT priced in here; these track list price.
  'z-ai/glm-5.3-flash': { input: 0.54, output: 1.79 },
  // $0.08/M in, $0.18/M out. Runs the internal personas (Summarizer, TitleGen)
  // and the config default. The slug is served by ~28 endpoints spanning
  // $0.03-$0.44 in and $0.10-$1.32 out, so there is no single true rate; pegged
  // to the 5th-cheapest, which covers the realistic landing band without
  // charging ceiling prices on the common path.
  'deepseek/deepseek-v4-flash-0731': { input: 0.29, output: 0.64 },
  // $0.14/M in, $0.28/M out
  'xiaomi/mimo-v2.5': { input: 0.5, output: 1 },
  // $2/M in, $6/M out
  'x-ai/grok-4.5': { input: 7, output: 21.43 },
  // $0.03/M in, $0.13/M out
  'qwen/qwen3.7-flash': { input: 0.11, output: 0.46 },
  // Free tier — costs nothing, so it charges nothing (see FREE_MODELS).
  'openrouter/free': { input: 0, output: 0 },
};

/**
 * $ per generated image, for models billed per image rather than per token.
 * Image models don't report usable prompt/completion counts, so they can't ride
 * the token multipliers above — the price is per output image instead.
 */
const MODEL_USD_PER_IMAGE: Record<string, number> = {
  // Meta: Muse Image. OpenRouter bills it at $2.3952/M image tokens; a standard
  // output runs ~4.2k image tokens, so ~$0.01/image.
  'meta/muse-image': 0.01,
  // Gemini 3.1 Flash Lite Image. Billed on completion tokens ($1.50/M), and an
  // image lands ~22.4k of them.
  'google/gemini-3.1-flash-lite-image': 0.03363,
};

/**
 * Surcharge applied to image generation on top of list price. An image is a
 * single expensive call that produces no reusable context, and it's the easiest
 * way for one member to spend the shared budget, so it bills above cost.
 */
export const IMAGE_CREDIT_MULTIPLIER = 1.5;

/**
 * Models that are free to run. They bill 0 credits AND skip the rate-limit
 * reservation entirely (see generateContent), so a user who has exhausted
 * their paid budget can still talk to them.
 */
const FREE_MODELS = new Set<string>(['openrouter/free']);

export function isFreeModel(model: string): boolean {
  return FREE_MODELS.has(model);
}

const DEFAULT_MULTIPLIERS: ModelMultipliers = { input: 1, output: 1 };

/**
 * Flat completion-side allowance for in-flight rate-limit reservations (see
 * AiUsageModel.tryReserve). Actual usage is recorded from the provider's real
 * usage fields — the estimate only bounds how many concurrent requests can be
 * in flight before the limit bites.
 */
export const ESTIMATED_COMPLETION_TOKENS = 4096;

function getModelMultipliers(model: string): ModelMultipliers {
  return MODEL_MULTIPLIERS[model] ?? DEFAULT_MULTIPLIERS;
}

/** Credits charged for a call. Fractional — callers round as needed. */
export function creditsForTokens(
  model: string,
  promptTokens: number,
  completionTokens: number,
): number {
  const mult = getModelMultipliers(model);
  return promptTokens * mult.input + completionTokens * mult.output;
}

/** USD cost derived from the same multipliers (credits × $0.28 per 1M). */
export function usdCostForTokens(
  model: string,
  promptTokens: number,
  completionTokens: number,
): number {
  return (creditsForTokens(model, promptTokens, completionTokens)
    * CREDIT_BASE_USD_PER_MILLION) / 1_000_000;
}

/** Images that actually bill. Negative/fractional counts collapse to 0. */
function billableImageCount(images: number): number {
  return Number.isFinite(images) ? Math.max(0, Math.trunc(images)) : 0;
}

/**
 * True list cost of generating `images` with `model`. Unpriced models bill $0 —
 * they still cost real money, so a new image model must be added to
 * MODEL_USD_PER_IMAGE or it generates for free.
 */
export function usdCostForImages(model: string, images = 1): number {
  return (MODEL_USD_PER_IMAGE[model] ?? 0) * billableImageCount(images);
}

/**
 * Credits charged for generated images: the list cost converted at the
 * $0.28/M = 1x base, times IMAGE_CREDIT_MULTIPLIER. Fractional — callers round
 * as needed.
 */
export function creditsForImages(model: string, images = 1): number {
  return ((usdCostForImages(model, images) / CREDIT_BASE_USD_PER_MILLION) * 1_000_000)
    * IMAGE_CREDIT_MULTIPLIER;
}
