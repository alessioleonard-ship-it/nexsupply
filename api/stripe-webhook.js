import { createHmac, timingSafeEqual } from 'node:crypto';
import { CATALOG } from './catalog.js';

export const config = { api: { bodyParser: false } };

async function readRawBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

function verifyStripeSignature(rawBody, header, secret) {
  if (!header) return false;
  const parts = header.split(',').map(part => part.split('='));
  const timestamp = parts.find(([key]) => key === 't')?.[1];
  const signatures = parts.filter(([key]) => key === 'v1').map(([, value]) => value);
  if (!timestamp || !/^\d+$/.test(timestamp) || !signatures.length || Math.abs(Date.now()/1000-Number(timestamp))>300) return false;
  const expected = createHmac('sha256', secret).update(timestamp+'.'+rawBody.toString('utf8')).digest('hex');
  return signatures.some(signature => {
    if (!/^[a-f0-9]{64}$/i.test(signature)) return false;
    const a=Buffer.from(signature,'hex'), b=Buffer.from(expected,'hex');
    return a.length===b.length && timingSafeEqual(a,b);
  });
}
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

export default async function handler(req,res) {
  if(req.method!=='POST'){res.setHeader('Allow','POST');return res.status(405).send('Method not allowed');}
  const secret=process.env.STRIPE_TEST_WEBHOOK_SECRET;
  const resend=process.env.RESEND_API_KEY, from=process.env.RESEND_FROM_EMAIL;
  if(!secret || !resend || !from) return res.status(503).send('Test webhook/email configuration missing');
  const raw=await readRawBody(req);
  if(!verifyStripeSignature(raw,req.headers['stripe-signature'],secret)) return res.status(400).send('Invalid signature');
  let event;
  try{event=JSON.parse(raw.toString('utf8'));}catch{return res.status(400).send('Invalid event');}
  if(event.livemode!==false) return res.status(400).send('Only Stripe test-mode events are accepted');
  if(!['checkout.session.completed','checkout.session.async_payment_succeeded'].includes(event.type)) return res.status(200).json({received:true});
  const session=event.data?.object;
  if(!session || session.payment_status!=='paid') return res.status(200).json({received:true});
  const email=session.customer_details?.email || session.customer_email;
  const category=session.metadata?.category || '';
  let suppliers=[];
  if (category) {
    if (!Object.prototype.hasOwnProperty.call(CATALOG, category)) return res.status(400).send('Unknown category');
    try { suppliers=JSON.parse(session.metadata?.supplier_links || '[]'); } catch { return res.status(400).send('Invalid supplier list'); }
    if (category === 'Mystery Box') {
      const allowed = Object.entries(CATALOG)
        .filter(([categoryName, items]) => categoryName !== 'Mystery Box' && Array.isArray(items))
        .flatMap(([categoryName, items]) => items.map(item => ({ name: item.name + ' (' + categoryName + ')', url: item.url })));
      if (!Array.isArray(suppliers) || suppliers.length !== 1 || !allowed.some(item => item.url === suppliers[0]?.url && item.name === suppliers[0]?.name)) return res.status(400).send('Mystery Box supplier mismatch');
    } else {
      const expected=CATALOG[category];
      if (!Array.isArray(suppliers) || suppliers.length!==expected.length || suppliers.some((item,i)=>item?.url!==expected[i].url || item?.name!==expected[i].name)) return res.status(400).send('Supplier list mismatch');
    }
  } else {
    const rawUrl=session.metadata?.supplier_url;
    let supplier;
    try{supplier=new URL(rawUrl);}catch{return res.status(400).send('Invalid supplier URL');}
    const host=supplier.hostname.toLowerCase();
    if(supplier.protocol!=='https:' || !(host==='weidian.com'||host.endsWith('.weidian.com'))) return res.status(400).send('Invalid supplier URL');
    suppliers=[{name:session.metadata?.supplier_name || 'Fournisseur',url:supplier.href}];
  }
  if(!email) return res.status(400).send('Missing customer email');
  const safeCategory=escapeHtml(category);
  const linksHtml=suppliers.map((item,index)=>'<li style="margin:10px 0"><strong>'+escapeHtml(item.name)+'</strong><br><a href="'+escapeHtml(item.url)+'">Ouvrir le lien fournisseur</a></li>').join('');
  const itemLabel=category ? 'la catégorie <strong>'+safeCategory+'</strong>' : 'le fournisseur demandé';

  try{
    const sent=await fetch('https://api.resend.com/emails',{
      method:'POST',
      headers:{Authorization:'Bearer '+resend,'Content-Type':'application/json','Idempotency-Key':'nexsupply-test-'+session.id},
      body:JSON.stringify({
        from,to:[email],subject:'Vos liens NexSupply — paiement de test confirmé',
        html:'<div style="font-family:Arial,sans-serif;line-height:1.6;color:#171323"><h2>Simulation Stripe confirmée</h2><p>Le paiement de <strong>4,99 € en mode test</strong> a été simulé.</p><p><strong>Aucun argent réel n’a été prélevé.</strong></p><p>Voici les liens pour '+itemLabel+' :</p><ol>'+linksHtml+'</ol><p style="font-size:12px;color:#666">E-mail de test NexSupply. Il ne constitue pas une preuve d’achat réel.</p></div>'
      })
    });
    if(!sent.ok)return res.status(502).send('Email provider rejected message');
    return res.status(200).json({received:true,emailSent:true});
  }catch{return res.status(502).send('Email delivery failed');}
}
