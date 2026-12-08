import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);

  try {
    const body = await request.json();
    const action = String(body?.action ?? "get");
    const token = String(body?.invoiceToken ?? "");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(token)) {
      return jsonResponse({ error: "Tautan invoice tidak valid." }, 400);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceRoleKey) throw new Error("Server configuration is missing.");
    const client = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });

    if (action === "confirm-delivery") {
      const { data, error } = await client.rpc("confirm_customer_delivery", { p_invoice_token: token });
      if (error) return jsonResponse({ error: error.message }, 400);
      return jsonResponse({ confirmed: true, orderNumber: data?.order_number, receivedAt: data?.received_at });
    }
    if (action === "unsubscribe-whatsapp") {
      const { data, error } = await client.rpc("unsubscribe_order_whatsapp", { p_invoice_token: token });
      if (error) return jsonResponse({ error: error.message }, 400);
      return jsonResponse({ unsubscribed: true, orderNumber: data?.order_number });
    }
    if (action !== "get") return jsonResponse({ error: "Aksi tidak didukung." }, 400);

    const { data: order, error: orderError } = await client.from("orders")
      .select("id,order_number,customer_name,customer_phone,customer_email,address_line,province,city,district,postal_code,customer_note,status,payment_status,payment_method,shipping_status,shipping_provider,shipping_service,tracking_number,tracking_last_status,tracking_last_event,tracking_checked_at,tracking_error,tracking_delivered_at,tracking_pod_receiver,tracking_pod_at,customer_received_at,delivered_at,whatsapp_notifications_opt_in,subtotal_amount,discount_amount,discount_percent,packaging_fee,shipping_fee,total_amount,created_at")
      .eq("customer_invoice_token", token).maybeSingle();
    if (orderError) throw orderError;
    if (!order) return jsonResponse({ error: "Invoice tidak ditemukan atau tautan sudah kedaluwarsa." }, 404);

    const { data: items, error: itemsError } = await client.from("order_items")
      .select("product_name,color_name,size_name,quantity,unit_price,line_total")
      .eq("order_id", order.id).order("created_at", { ascending: true });
    if (itemsError) throw itemsError;
    return jsonResponse({ order, items: items ?? [] });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invoice could not be loaded.";
    console.error("Customer invoice request failed:", message);
    return jsonResponse({ error: "Invoice belum dapat dimuat. Coba lagi beberapa saat." }, 500);
  }
});
