export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Méthode non autorisée.' });
  }

  const { email, supplierUrl, supplierName } = req.body || {};
  const emailValue = typeof email === 'string' ? email.trim() : '';
  const urlValue = typeof supplierUrl === 'string' ? supplierUrl : '';
  const nameValue = typeof supplierName === 'string' ? supplierName.slice(0, 80) : 'Fournisseur';

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailValue) || emailValue.length > 254) {
    return res.status(400).json({ error: 'Adresse e-mail invalide.' });
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(urlValue);
  } catch {
    return res.status(400).json({ error: 'Lien fournisseur invalide.' });
  }

  const host = parsedUrl.hostname.toLowerCase();
  if (parsedUrl.protocol !== 'https:' || !(host === 'weidian.com' || host.endsWith('.weidian.com'))) {
    return res.status(400).json({ error: 'Seuls les liens Weidian sont autorisés.' });
  }

  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM_EMAIL;
  if (!apiKey || !from) {
    return res.status(503).json({ error: 'Envoi e-mail indisponible pour le moment.' });
  }

  const safeName = nameValue.replace(/[<>]/g, '');
  const emailHtml = `
    <div style="font-family:Arial,sans-serif;line-height:1.6;color:#171323">
      <h2>Votre lien NexSupply</h2>
      <p>Vous avez effectué une <strong>simulation gratuite</strong> sur NexSupply.</p>
      <p><strong>Aucun paiement n'a été effectué.</strong> Ce message ne constitue ni une commande réelle ni une preuve d'achat.</p>
      <p>Voici le lien externe que vous avez demandé pour : <strong>${safeName}</strong></p>
      <p><a href="${parsedUrl.href}">Ouvrir le lien fournisseur</a></p>
      <p style="font-size:12px;color:#666">NexSupply ne vérifie pas l'identité du vendeur, l'authenticité ou la conformité des articles, ni les conditions de livraison. Vérifiez ces éléments directement auprès du vendeur.</p>
    </div>`;

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from,
        to: [emailValue],
        subject: 'Votre lien fournisseur — NexSupply (simulation)',
        html: emailHtml
      })
    });
    if (!response.ok) {
      return res.status(502).json({ error: 'Impossible d’envoyer l’e-mail. Réessaie plus tard.' });
    }
    return res.status(200).json({ success: true });
  } catch {
    return res.status(502).json({ error: 'Erreur lors de l’envoi de l’e-mail.' });
  }
}
