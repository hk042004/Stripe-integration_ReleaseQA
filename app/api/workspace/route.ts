export function GET() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  const auth = url && key && process.env.SUPABASE_SECRET_KEY ? { url, key } : null;
  const stripeKeyReady = /^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY?.trim() ?? "");
  const webhookReady = (process.env.STRIPE_WEBHOOK_SECRET?.trim() ?? "").startsWith("whsec_");
  const priceReady = /^price_[A-Za-z0-9]+$/.test(process.env.STRIPE_METERED_PRICE_ID?.trim() ?? "");
  const originReady = !!process.env.APP_ORIGIN?.trim();
  const billing = !!auth && stripeKeyReady && webhookReady;
  const meteredBilling = billing && priceReady && originReady;
  return Response.json({ auth, billing, meteredBilling,
    setup: { stripeKeyReady, webhookReady, priceReady, originReady },
  }, { headers: { "Cache-Control": "no-store" } });
}
