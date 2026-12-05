import { reviewSchema, type Review } from "./contract";
export interface ReviewRepository {
  read(id: string): Promise<Review | null>;
  save(review: Review): Promise<void>;
}
export class BrowserReviewRepository implements ReviewRepository {
  private key(id: string) { return "release-qa:1:" + id; }
  async read(id: string) {
    const raw = localStorage.getItem(this.key(id));
    if (!raw) return null;
    const review = reviewSchema.parse(JSON.parse(raw));
    if (review.id !== id) throw new Error("Saved review ID does not match.");
    return review;
  }
  async save(review: Review) {
    localStorage.setItem(this.key(review.id), JSON.stringify(reviewSchema.parse(review)));
  }
}
