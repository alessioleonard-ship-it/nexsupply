import { createHmac, timingSafeEqual } from 'node:crypto';

export const config = { api: { bodyParser: false } };

async function readRawBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

function verifyStripeSignature(rawBody, signatureHeader, secret) {
  if (!signatureHeader) return false;
  const parts = signatureHeader.split(',').map(part => part.split('='));
  const timestamp = parts.find(([key]) => key === 't')?.[1];
  const signatures = parts.filter(([key]) => key === 'v1').map(([, value]) => value);
  if (!timestamp || !/^\d+$/.test(timestamp) || !signatures.length) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;

  const expected = createHmac('sha256', secret)
    .update(timestamp + '.' + rawBody.toString('utf8'))
    .digest('hex');

  return signatures.some(signature => {
    if (!/^[a-f0-9]{64}$/i.test(signature)) return false;
    const a = Buffer.from(signature, 'hex');
    const b = Buffer.from(expected, 'hex');
    return a.length === b.length && timingSafeEqual(a, b);
  });
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).send('Method not allowed');
  }

  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  const resendKey = process.env.RESEND_API_KEY;
  const fromEmail = process.env.RESEND_FROM_EMAIL;
  if (!webhookSecret || !resendKey || !fromEmail) {
    return res.status(500).send('Webhook email configuration missing');
  }

  const rawBody = await readRawBody(req);
  if (!verifyStripeSignature(rawBody, req.headers['stripe-signature'], webhookSecret)) {
    return res.status(400).send('Invalid Stripe signature');
  }

  let event;
  try {
    event = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return res.status(400).send('Invalid event body');
  }

  if (!['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type)) {
    return res.status(200).json({ received: true });
  }

  const session = event.data && event.data.object;
  if (!session || session.payment_status !== 'paid') {
    return res.status(200).json({ received: true });
  }

  const item = session.metadata && session.metadata.item;
  const products = {
    pulls: { name: 'Pulls', link: process.env.SUPPLIER_LINK_PULLS },
    doudounes: { name: 'Doudounes', link: process.env.SUPPLIER_LINK_DOUDOUNES },
    tshirts: { name: 'T-shirts', link: process.env.SUPPLIER_LINK_TSHIRTS },
    bracelets: { name: 'Bracelets', link: process.env.SUPPLIER_LINK_BRACELETS },
    portefeuilles: { name: 'Portefeuilles', link: process.env.SUPPLIER_LINK_PORTEFEUILLES },
    chaussures: { name: 'Chaussures', link: process.env.SUPPLIER_LINK_CHAUSSURES }
  };

  const product = products[item];
  const email = session.customer_details?.email || session.customer_email;
  if (!product || !product.link || !email || !/^https:\/\//i.test(product.link)) {
    return res.status(500).send('Missing product link or customer email');
  }

  const safeName = escapeHtml(product.name);
  const safeLink = escapeHtml(product.link);
  try {
    const emailResponse = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + resendKey,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'stripe-checkout-' + session.id
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [email],
        subject: 'Ton accès fournisseur NEXSUPPLY – ' + product.name,
        html: '<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#222"><h2>Merci pour ton achat !</h2><p>Ton paiement a bien été confirmé.</p><p>Voici ton accès fournisseur pour <strong>' + safeName + '</strong> :</p><p><a href="' + safeLink + '" style="display:inline-block;padding:12px 18px;background:#7655e8;color:#fff;text-decoration:none;border-radius:8px">Accéder au fournisseur</a></p><p>Merci de faire confiance à NEXSUPPLY.</p></div>'
      })
    });
    if (!emailResponse.ok) {
      return res.status(502).send('Email provider rejected the message');
    }
    return res.status(200).json({ received: true, emailSent: true });
  } catch {
    return res.status(500).send('Email delivery failed');
  }
}
