import { z } from "zod";
import { reviewSchema, type Review } from "../contract";
import type { ReviewRepository } from "../repository";
import { dataRequest, RequestError, type OwnerSession } from "./supabase";

const rows = z.array(z.object({ version: z.uuid(), review: reviewSchema })).max(1);

export class SupabaseReviewRepository implements ReviewRepository {
  constructor(private readonly session: OwnerSession) {}

  private path(id: string, version?: string) {
    const query = new URLSearchParams({ owner_id: "eq." + this.session.ownerId, id: "eq." + id, select: "review,version" });
    if (version) query.set("version", "eq." + version);
    return "release_qa_reviews?" + query;
  }

  async readVersioned(id: string) {
    const response = await dataRequest(this.session, this.path(id));
    if (!response.ok) throw new RequestError(503, "Shared review storage is currently unavailable.");
    return rows.parse(await response.json())[0] ?? null;
  }

  async read(id: string) {
    return (await this.readVersioned(id))?.review ?? null;
  }

  async save(review: Review) {
    const previous = await this.readVersioned(review.id);
    await this.saveVersioned(review, previous?.version ?? null);
  }

  async saveVersioned(input: Review, expected: string | null) {
    const review = reviewSchema.parse(input);
    const version = crypto.randomUUID();
    const response = await dataRequest(this.session,
      expected ? this.path(review.id, expected) : "release_qa_reviews?select=review,version", {
        method: expected ? "PATCH" : "POST",
        headers: { "content-type": "application/json", prefer: "return=representation" },
        body: JSON.stringify(expected ? { review, version } : {
          owner_id: this.session.ownerId, id: review.id, review, version,
        }),
      });
    if (response.status === 409) throw new RequestError(412, "The shared review changed. Reload it and retry.");
    if (!response.ok) throw new RequestError(503, "Shared review storage is currently unavailable.");
    const saved = rows.parse(await response.json())[0];
    if (!saved) throw new RequestError(412, "The shared review changed. Reload it and retry.");
    return saved;
  }
}
