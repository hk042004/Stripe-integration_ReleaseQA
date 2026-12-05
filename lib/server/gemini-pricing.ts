import { z } from "zod";

export const geminiTextModel = "gemini-3.5-flash-lite";
export const geminiImageModel = "gemini-3.1-flash-lite-image";

// USD per million tokens on the paid Standard tier, checked December 2026.
const inputRate = 0.30;
const cachedInputRate = 0.03;
const outputRate = 2.50;
const markup = 1.30;

const usage = z.object({
  promptTokenCount: z.number().int().nonnegative(),
  candidatesTokenCount: z.number().int().nonnegative(),
  thoughtsTokenCount: z.number().int().nonnegative().optional(),
  cachedContentTokenCount: z.number().int().nonnegative().optional(),
});

export function priceGeminiTextUsage(raw: unknown) {
  const value = usage.parse(raw);
  const cached = Math.min(value.cachedContentTokenCount ?? 0, value.promptTokenCount);
  const inputCostUsd = ((value.promptTokenCount - cached) * inputRate + cached * cachedInputRate) / 1_000_000;
  const outputCostUsd = ((value.candidatesTokenCount + (value.thoughtsTokenCount ?? 0)) * outputRate) / 1_000_000;
  const providerCostUsd = inputCostUsd + outputCostUsd;
  return {
    model: geminiTextModel,
    inputTokens: value.promptTokenCount,
    cachedInputTokens: cached,
    outputTokens: value.candidatesTokenCount,
    thinkingTokens: value.thoughtsTokenCount ?? 0,
    providerCostUsd,
    customerChargeUsd: providerCostUsd * markup,
    ratesUsdPerMillion: { input: inputRate, cachedInput: cachedInputRate, output: outputRate },
    markup,
  };
}
