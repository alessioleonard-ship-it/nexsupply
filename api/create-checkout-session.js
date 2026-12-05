import { CATALOG } from './catalog.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Méthode non autorisée.' });
  }

  // Test-mode only: never fall back to a live Stripe secret.
  const stripeKey = process.env.STRIPE_TEST_SECRET_KEY;
  if (!stripeKey || !stripeKey.startsWith('sk_test_')) {
    return res.status(503).json({ error: 'Le mode test Stripe doit être configuré avec une clé sk_test_.' });
  }

  const { supplierUrl, supplierName, category } = req.body || {};
  const requested = Array.isArray(req.body?.categories) ? req.body.categories : (typeof category === 'string' ? [category] : []);
  const categories = [...new Set(requested)];
  if (!categories.length || categories.length > 20 || categories.some(item => typeof item !== 'string' || !Object.prototype.hasOwnProperty.call(CATALOG, item))) {
    return res.status(400).json({ error: 'Sélection d’articles invalide.' });
  }

  const discountPercent = categories.length >= 5 ? 15 : categories.length === 4 ? 10 : categories.length === 3 ? 5 : categories.length === 2 ? 2 : 0;
  const subtotal = categories.length * 499;
  const discount = Math.round(subtotal * discountPercent / 100);
  const total = subtotal - discount;
  const suppliersByCategory = {};
  for (const selected of categories) {
    if (selected === 'Mystery Box') {
      const choices = Object.entries(CATALOG)
        .filter(([categoryName, items]) => categoryName !== 'Mystery Box' && Array.isArray(items))
        .flatMap(([categoryName, items]) => items.map(item => ({ ...item, category: categoryName })));
      if (!choices.length) return res.status(503).json({ error: 'Aucun fournisseur disponible pour la sélection aléatoire.' });
      const chosen = choices[Math.floor(Math.random() * choices.length)];
      suppliersByCategory[selected] = [{ name: chosen.name + ' (' + chosen.category + ')', url: chosen.url }];
    } else {
      suppliersByCategory[selected] = CATALOG[selected];
    }
  }

  const categoryLabel = categories.join(', ');
  const mysterySupplier = categories.includes('Mystery Box') ? suppliersByCategory['Mystery Box'][0] : null;
  const mysteryParts = mysterySupplier ? mysterySupplier.name.match(/^(.+) \((.+)\)$/) : null;
  const form = new URLSearchParams({
    mode: 'payment',
    success_url: 'https://nexsupply-two.vercel.app/?checkout=success',
    cancel_url: 'https://nexsupply-two.vercel.app/?checkout=cancel',
    'line_items[0][price_data][currency]': 'eur',
    'line_items[0][price_data][unit_amount]': String(total),
    'line_items[0][price_data][product_data][name]': categories.length > 1 ? 'Pack NexSupply — ' + categories.length + ' articles (' + discountPercent + '% de remise)' : 'Accès fournisseur NexSupply — ' + categoryLabel,
    'line_items[0][quantity]': '1',
    'billing_address_collection': 'auto',
    'metadata[cart_categories]': JSON.stringify(categories),
    'metadata[discount_percent]': String(discountPercent),
    'metadata[subtotal_cents]': String(subtotal),
    ...(mysterySupplier && mysteryParts ? { 'metadata[mystery_supplier_name]': mysteryParts[1], 'metadata[mystery_supplier_category]': mysteryParts[2] } : {}),
    'metadata[category]': categories.length === 1 ? categories[0] : ''
  });

  try {
    const response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + stripeKey, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form
    });
    const data = await response.json();
    if (!response.ok || !data.url) {
      return res.status(502).json({ error: 'Stripe n’a pas pu préparer le paiement.' });
    }
    return res.status(200).json({ url: data.url });
  } catch {
    return res.status(502).json({ error: 'Connexion à Stripe impossible.' });
  }
}
