export function GET() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  const auth = url && key && process.env.SUPABASE_SECRET_KEY ? { url, key } : null;
  const billing = !!auth && /^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY?.trim() ?? "") &&
    (process.env.STRIPE_WEBHOOK_SECRET?.trim() ?? "").startsWith("whsec_");
  const meteredBilling = billing && /^price_[A-Za-z0-9]+$/.test(process.env.STRIPE_METERED_PRICE_ID?.trim() ?? "") && !!process.env.APP_ORIGIN?.trim();
  return Response.json({ auth, billing, meteredBilling }, { headers: { "Cache-Control": "no-store" } });
}
