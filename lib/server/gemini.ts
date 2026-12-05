import { z } from "zod";
import { acceptGrammarResult, type GrammarCaseInput, type GrammarResult } from "../credit-contract";
import { RequestError } from "./supabase";

const modelName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;

export function geminiConfigured() {
  const key = process.env.GEMINI_API_KEY?.trim();
  const model = process.env.GEMINI_TEXT_MODEL?.trim() || "gemini-3.5-flash-lite";
  return !!key && key.length >= 20 && !/\s/.test(key) && modelName.test(model);
}

export function geminiConfig() {
  if (!geminiConfigured()) {
    throw new RequestError(503, "AI processing setup pending. Add the Gemini API key on the server.");
  }
  return {
    key: process.env.GEMINI_API_KEY!.trim(),
    model: process.env.GEMINI_TEXT_MODEL?.trim() || "gemini-3.5-flash-lite",
  };
}

const responseSchema = {
  type: "object",
  properties: {
    summary: { type: "string" },
    cases: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          assessment: { type: "string", enum: ["clear", "review", "changes"] },
          notes: { type: "string" },
          suggestion: { type: "string" },
        },
        required: ["id", "assessment", "notes", "suggestion"],
      },
    },
  },
  required: ["summary", "cases"],
};

const geminiResponse = z.object({
  candidates: z.array(z.object({
    finishReason: z.string().optional(),
    content: z.object({
      parts: z.array(z.object({ text: z.string().optional() })).optional(),
    }).optional(),
  })).min(1),
});

export async function reviewGrammar(cases: GrammarCaseInput[]): Promise<GrammarResult> {
  const { key, model } = geminiConfig();
  let response: Response;
  try {
    response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent", {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: [
          "You review user-interface copy for grammar, tone, and naturalness.",
          "Do not change the product meaning, and do not comment on layout, CSS, or code.",
          "For each case, set assessment to clear when the wording is already natural, review when a person should look, or changes when you recommend different wording.",
          "notes explains the judgment in English.",
          "suggestion is the recommended wording in the same language as the source copy.",
          "When assessment is clear, suggestion must repeat the source copy exactly.",
          "Return only the given case ids.",
        ].join(" ") }] },
        contents: [{ role: "user", parts: [{ text: JSON.stringify({ cases }) }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 4096, responseMimeType: "application/json", responseSchema },
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new Error("The AI review did not respond. Run it again as a new review.");
  }
  if (!response.ok) throw new Error("The AI review did not respond. Run it again as a new review.");
  const payload = geminiResponse.safeParse(await response.json().catch(() => null));
  const candidate = payload.success ? payload.data.candidates[0] : undefined;
  const text = candidate?.content?.parts?.map(part => part.text ?? "").join("").trim() ?? "";
  if (!candidate || candidate.finishReason && !["STOP", "MAX_TOKENS"].includes(candidate.finishReason) || !text) {
    throw new Error("The AI review did not return a usable result. Run it again as a new review.");
  }
  let json: unknown;
  try { json = JSON.parse(text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")); }
  catch { throw new Error("The AI review did not return a usable result. Run it again as a new review."); }
  return acceptGrammarResult(cases, json);
}
