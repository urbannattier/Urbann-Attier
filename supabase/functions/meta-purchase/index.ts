import { withSupabase } from "npm:@supabase/server@1";
function reply(body: unknown, status=200) { return new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json"}}); }
async function hash(v:string) { const d=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(v)); return [...new Uint8Array(d)].map(x=>x.toString(16).padStart(2,"0")).join(""); }
function phone(v:unknown) { let p=String(v??"").replace(/\D/g,""); if(p.startsWith("0"))p="62"+p.slice(1); else if(p.startsWith("8"))p="62"+p; return p||null; }
export default { fetch: withSupabase({auth:"secret"},async(req,ctx)=>{
 if(req.method!=="POST")return reply({error:"Method not allowed"},405);
 const pixel=Deno.env.get("META_PIXEL_ID"), token=Deno.env.get("META_CAPI_ACCESS_TOKEN"), version=Deno.env.get("META_GRAPH_API_VERSION") || "v27.0";
 if(!pixel||!token||!version||!/^v\d+\.\d+$/.test(version))return reply({error:"Meta CAPI secrets belum lengkap"},500);
 const db=ctx.supabaseAdmin; let id="";
 try {
  const payload=await req.json(); id=String(payload?.record?.id??"");
  if(!/^[0-9a-f-]{36}$/i.test(id))return reply({error:"Invalid event id"},400);
  const {data:claimed,error:ce}=await db.rpc("claim_meta_purchase_event",{p_event_id:id}); if(ce)throw ce;
  if(!claimed)return reply({status:"already_processed"});
  const {data:box,error:be}=await db.from("meta_purchase_outbox").select("order_id").eq("id",id).single(); if(be)throw be;
  const {data:o,error:oe}=await db.from("orders").select("id,order_number,status,payment_status,stock_deducted_at,customer_name,customer_phone,customer_email,total_amount,shipping_fee,paid_at,created_at").eq("id",box.order_id).single(); if(oe)throw oe;
  if(o.payment_status!=="paid"||o.status!=="paid"||!o.stock_deducted_at)throw new Error("Order not eligible for Purchase");
  const {data:items,error:ie}=await db.from("order_items").select("product_id,product_name,quantity,unit_price").eq("order_id",o.id); if(ie)throw ie; if(!items?.length)throw new Error("Order items missing");
  const ids=[...new Set(items.map((x)=>x.product_id).filter((x)=>x!==null))]; const sku=new Map();
  if(ids.length){const {data:ps,error:pe}=await db.from("products").select("id,sku").in("id",ids);if(pe)throw pe;for(const p of ps??[])if(p.sku)sku.set(Number(p.id),String(p.sku));}
  const contents=items.map((x)=>({id:x.product_id===null?String(x.product_name):(sku.get(Number(x.product_id))||String(x.product_id)),quantity:Number(x.quantity),item_price:Number(x.unit_price)}));
  const ud:any={}; const em=String(o.customer_email??"").trim().toLowerCase(); if(em)ud.em=[await hash(em)];
  const ph=phone(o.customer_phone); if(ph)ud.ph=[await hash(ph)];
  const names=String(o.customer_name??"").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").split(/\s+/); if(names[0])ud.fn=[await hash(names[0])]; if(names.length>1)ud.ln=[await hash(names.slice(1).join(" "))];
  const eventTime=Math.floor(new Date(o.paid_at??o.created_at).getTime()/1000); if(!Number.isSafeInteger(eventTime)||eventTime<=0)throw new Error("Invalid order event time");
  const event={event_name:"Purchase",event_time:eventTime,event_id:id,action_source:"website",user_data:ud,custom_data:{currency:"IDR",value:Number(o.total_amount),order_id:String(o.order_number),content_type:"product",content_ids:contents.map(x=>x.id),contents,num_items:contents.reduce((n,x)=>n+x.quantity,0)}};
  const res=await fetch("https://graph.facebook.com/"+version+"/"+pixel+"/events?access_token="+encodeURIComponent(token),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({data:[event]})});
  const result=await res.json().catch(()=>({})); if(!res.ok||result?.error)throw new Error("Meta API error HTTP "+res.status+": "+String(result?.error?.message??""));
  const {error:fe}=await db.rpc("finish_meta_purchase_event",{p_event_id:id,p_success:true,p_error:null});if(fe)throw fe;
  return reply({status:"sent",events_received:result?.events_received??null});
 } catch(e) { const msg=e instanceof Error?e.message:"Meta event failed"; if(id)await db.rpc("finish_meta_purchase_event",{p_event_id:id,p_success:false,p_error:msg.slice(0,500)}); console.error(msg); return reply({error:msg},500); }
}) };