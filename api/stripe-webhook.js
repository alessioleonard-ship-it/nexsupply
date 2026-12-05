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
  let categories=[];
  try { categories=JSON.parse(session.metadata?.cart_categories || '[]'); } catch { return res.status(400).send('Invalid cart'); }
  if (!Array.isArray(categories) || !categories.length || categories.length > 20 || categories.some(item => typeof item !== 'string' || !Object.prototype.hasOwnProperty.call(CATALOG,item))) return res.status(400).send('Invalid cart categories');
  const discountPercent=Number(session.metadata?.discount_percent || 0);
  const expectedDiscount=categories.length>=5?15:categories.length===4?10:categories.length===3?5:categories.length===2?2:0;
  if(discountPercent!==expectedDiscount) return res.status(400).send('Invalid discount');
  const suppliers=[];
  for(const category of categories){
    if(category==='Mystery Box'){
      let chosen;
      try{chosen=JSON.parse(session.metadata?.mystery_supplier || 'null');}catch{return res.status(400).send('Invalid Mystery Box supplier');}
      const allowed=Object.entries(CATALOG).filter(([name,items])=>name!=='Mystery Box'&&Array.isArray(items)).flatMap(([name,items])=>items.map(item=>({name:item.name+' ('+name+')',url:item.url})));
      if(!chosen||!allowed.some(item=>item.name===chosen.name&&item.url===chosen.url))return res.status(400).send('Mystery Box supplier mismatch');
      suppliers.push({name:'Mystery Box — '+chosen.name,url:chosen.url});
    }else{
      suppliers.push(...CATALOG[category].map(item=>({name:category+' — '+item.name,url:item.url})));
    }
  }
  const email=session.customer_details?.email || session.customer_email;
  const subtotalCents=Number(session.metadata?.subtotal_cents || categories.length*499);
  const amountPaid=Number(session.amount_total || 0);
  const linksHtml=suppliers.map(item=>'<li style="margin:10px 0"><strong>'+escapeHtml(item.name)+'</strong><br><a href="'+escapeHtml(item.url)+'">Ouvrir le lien fournisseur</a></li>').join('');
  const itemLabel=categories.map(escapeHtml).join(', ');
  const discountLine=discountPercent?'<p>Remise appliquée : <strong>'+discountPercent+' %</strong> (−'+((subtotalCents-amountPaid)/100).toFixed(2).replace('.',',')+' €).</p>':'';

  if(!email) return res.status(400).send('Missing customer email');
  const safeCategory=escapeHtml(category);
  const linksHtml=suppliers.map((item,index)=>'<li style="margin:10px 0"><strong>'+escapeHtml(item.name)+'</strong><br><a href="'+escapeHtml(item.url)+'">Ouvrir le lien fournisseur</a></li>').join('');
  const itemLabel=category ? 'la catégorie <strong>'+safeCategory+'</strong>' : 'le fournisseur demandé';

  try{
    const sent=await fetch('https://api.resend.com/emails',{
      method:'POST',
      headers:{Authorization:'Bearer '+resend,'Content-Type':'application/json','Idempotency-Key':'nexsupply-cart-'+session.id},
      body:JSON.stringify({
        from,to:[email],subject:'Votre commande NexSupply — récapitulatif',
        html:'<div style="font-family:Arial,sans-serif;line-height:1.6;color:#171323"><h2>Récapitulatif de votre commande NexSupply</h2><p>Articles sélectionnés : <strong>'+itemLabel+'</strong>.</p><p>Sous-total : <strong>'+(subtotalCents/100).toFixed(2).replace('.',',')+' €</strong>.</p>'+discountLine+'<p>Total de la commande : <strong>'+(amountPaid/100).toFixed(2).replace('.',',')+' €</strong>.</p><p><strong>Environnement de test : aucun argent réel n’a été prélevé.</strong></p><p>Liens fournisseurs inclus :</p><ol>'+linksHtml+'</ol><p style="font-size:12px;color:#666">Cette confirmation correspond à une simulation et ne constitue pas un achat réel.</p></div>'
      })
    });
    if(!sent.ok)return res.status(502).send('Email provider rejected message');
    return res.status(200).json({received:true,emailSent:true});
  }catch{return res.status(502).send('Email delivery failed');}
}
