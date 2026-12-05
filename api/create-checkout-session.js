export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Méthode non autorisée.' });
  }

  const allowedOrigin = 'https://nexsupply-two.vercel.app';
  const origin = req.headers.origin;
  if (origin && origin !== allowedOrigin) {
    return res.status(403).json({ error: 'Origine non autorisée.' });
  }

  const products = {
    pulls: { name: 'Accès fournisseur – Pulls', amount: 499 },
    doudounes: { name: 'Accès fournisseur – Doudounes', amount: 590 },
    tshirts: { name: 'Accès fournisseur – T-shirts', amount: 390 },
    bracelets: { name: 'Accès fournisseur – Bracelets', amount: 390 },
    portefeuilles: { name: 'Accès fournisseur – Portefeuilles', amount: 450 },
    chaussures: { name: 'Accès fournisseur – Chaussures', amount: 490 }
  };

  let item;
  try {
    item = req.body && typeof req.body === 'object' ? req.body.item : null;
  } catch {
    item = null;
  }
  const product = products[item];
  if (!product) {
    return res.status(400).json({ error: 'Produit inconnu.' });
  }

  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey) {
    return res.status(500).json({ error: 'Configuration Stripe manquante sur le serveur.' });
  }

  const params = new URLSearchParams();
  params.set('mode', 'payment');
  params.set('line_items[0][price_data][currency]', 'eur');
  params.set('line_items[0][price_data][unit_amount]', String(product.amount));
  params.set('line_items[0][price_data][product_data][name]', product.name);
  params.set('line_items[0][quantity]', '1');
  params.set('customer_creation', 'always');
  params.set('metadata[item]', item);
  params.set('success_url', allowedOrigin + '/?paiement=succes');
  params.set('cancel_url', allowedOrigin + '/?paiement=annule');

  try {
    const stripeResponse = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + secretKey,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: params
    });
    const session = await stripeResponse.json();
    if (!stripeResponse.ok) {
      return res.status(502).json({ error: 'Stripe a refusé la création du paiement. Vérifie la configuration.' });
    }
    return res.status(200).json({ url: session.url });
  } catch (error) {
    return res.status(500).json({ error: 'Erreur serveur lors de la connexion à Stripe.' });
  }
}
