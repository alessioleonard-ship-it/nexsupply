export default async function handler(req, res) {
  res.setHeader('Allow', 'GET, HEAD');
  return res.status(410).json({ error: 'Les paiements sont désactivés sur NexSupply.' });
}
