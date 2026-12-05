import { z } from "zod";
import { runSchema } from "./contract";

const uploadSchema = z.object({
  name: z.string().min(1), html: z.string().min(1), title: z.string().min(1),
  detected: z.enum(["gu", "ta"]).nullable(), counts: z.object({ gu: z.number(), ta: z.number() }),
  removed: z.number(), copy: z.string(),
});
const savedSchema = z.object({
  id: z.uuid(), name: z.string().min(1), locale: z.enum(["gu", "ta"]),
  upload: uploadSchema, run: runSchema, savedAt: z.string(),
});
export type SavedUpload = z.infer<typeof savedSchema>;
const storageKey = "release-qa:uploaded-reviews:v1";

export function readUploadedReviews(): SavedUpload[] {
  const raw = localStorage.getItem(storageKey);
  if (!raw) return [];
  return z.array(savedSchema).parse(JSON.parse(raw));
}

export function saveUploadedReview(value: SavedUpload) {
  const parsed = savedSchema.parse(value);
  const previous = readUploadedReviews().filter(item => item.id !== parsed.id);
  localStorage.setItem(storageKey, JSON.stringify([parsed, ...previous].slice(0, 3)));
}
