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

  const { supplierUrl, supplierName } = req.body || {};
  let supplier;
  try { supplier = new URL(typeof supplierUrl === 'string' ? supplierUrl : ''); }
  catch { return res.status(400).json({ error: 'Lien fournisseur invalide.' }); }
  const host = supplier.hostname.toLowerCase();
  if (supplier.protocol !== 'https:' || !(host === 'weidian.com' || host.endsWith('.weidian.com'))) {
    return res.status(400).json({ error: 'Seuls les liens Weidian sont autorisés.' });
  }

  const name = typeof supplierName === 'string' ? supplierName.slice(0, 80).replace(/[<>]/g, '') : 'Accès fournisseur';
  const form = new URLSearchParams({
    mode: 'payment',
    success_url: 'https://nexsupply-two.vercel.app/?checkout=success',
    cancel_url: 'https://nexsupply-two.vercel.app/?checkout=cancel',
    'line_items[0][price_data][currency]': 'eur',
    'line_items[0][price_data][unit_amount]': '499',
    'line_items[0][price_data][product_data][name]': 'Accès fournisseur NexSupply — ' + name,
    'line_items[0][quantity]': '1',
    'billing_address_collection': 'auto',
    'metadata[supplier_url]': supplier.href,
    'metadata[supplier_name]': name
  });

  try {
    const response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + stripeKey, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form
    });
    const data = await response.json();
    if (!response.ok || !data.url) {
      return res.status(502).json({ error: 'Stripe n’a pas pu créer la session de test.' });
    }
    return res.status(200).json({ url: data.url });
  } catch {
    return res.status(502).json({ error: 'Connexion à Stripe impossible.' });
  }
}
