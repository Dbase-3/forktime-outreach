// Makes Lisna's prices and billing-portal settings in the Stripe account the API uses (test or live,
// whichever STRIPE_SECRET_KEY is). Safe to run again: everything is found by its lookup key or tag first.
//   node --env-file=.env scripts/stripe-setup.mjs
// Owner 2026-12-02: one plan, 200 a month, the same number in USD, AUD and CAD; extra numbers 10 a month.
// The account is shared with Forktime, so the portal gets its own settings (the default one is Forktime's).

import Stripe from "stripe";

const key = process.env.STRIPE_SECRET_KEY;
if (!key) {
  console.error("STRIPE_SECRET_KEY isn't set.");
  process.exit(1);
}
const stripe = new Stripe(key);
const mode = key.startsWith("sk_live") || key.startsWith("rk_live") ? "LIVE" : "test";

const PRICES = [
  { lookup: "lisna_monthly", product: "Lisna", description: "AI phone agents: 250 call minutes a month and one phone number", amount: 200 },
  { lookup: "lisna_extra_number", product: "Lisna extra phone number", description: "Another phone number for your Lisna agents", amount: 10 },
];

async function price({ lookup, product, description, amount }) {
  const found = (await stripe.prices.list({ lookup_keys: [lookup], active: true, expand: ["data.currency_options"] })).data[0];
  const want = { aud: amount * 100, cad: amount * 100 };
  if (found && found.unit_amount === amount * 100 && Object.entries(want).every(([c, a]) => found.currency_options?.[c]?.unit_amount === a)) {
    console.log(`${lookup}: already there (${found.id})`);
    return found;
  }
  const prod = await stripe.products.create({ name: product, description, metadata: { app: "lisna" } });
  const p = await stripe.prices.create({
    product: prod.id,
    currency: "usd",
    unit_amount: amount * 100,
    currency_options: { aud: { unit_amount: want.aud }, cad: { unit_amount: want.cad } },
    recurring: { interval: "month" },
    tax_behavior: "unspecified",
    lookup_key: lookup,
    transfer_lookup_key: true, // a changed amount moves the key to the new price
    metadata: { app: "lisna" },
  });
  console.log(`${lookup}: made ${p.id} ($${amount} USD/AUD/CAD a month)`);
  return p;
}

async function portal() {
  const all = await stripe.billingPortal.configurations.list({ active: true, limit: 100 });
  const found = all.data.find((c) => c.metadata?.app === "lisna");
  const settings = {
    business_profile: { headline: "Lisna: manage your subscription" },
    features: {
      invoice_history: { enabled: true },
      payment_method_update: { enabled: true },
      customer_update: { enabled: true, allowed_updates: ["email", "address", "tax_id"] },
      subscription_cancel: { enabled: true, mode: "at_period_end", cancellation_reason: { enabled: true, options: ["too_expensive", "missing_features", "unused", "other"] } },
      subscription_update: { enabled: false },
    },
    metadata: { app: "lisna" },
  };
  if (found) {
    await stripe.billingPortal.configurations.update(found.id, settings);
    console.log(`portal settings: updated ${found.id}`);
    return found;
  }
  const c = await stripe.billingPortal.configurations.create(settings);
  console.log(`portal settings: made ${c.id}`);
  return c;
}

console.log(`Stripe ${mode} mode`);
for (const p of PRICES) await price(p);
await portal();
