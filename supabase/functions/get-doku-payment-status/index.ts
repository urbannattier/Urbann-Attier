import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-api-version, x-supabase-auth-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return jsonResponse({ error: "Metode permintaan tidak didukung." }, 405);

  try {
    const body = await request.json();
    const checkoutToken = String(body?.checkoutToken ?? "");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(checkoutToken)) {
      return jsonResponse({ error: "Sesi pembayaran tidak valid." }, 400);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceRoleKey) throw new Error("Konfigurasi status pembayaran belum tersedia.");

    const client = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: order, error } = await client
      .from("orders")
      .select(`
        id, order_number, status, payment_status, payment_method,
        customer_name, customer_phone, address_line, province, city, district, postal_code, customer_note,
        subtotal_amount, campaign_discount_amount, discount_amount, packaging_fee, shipping_fee,
        shipping_provider, shipping_service, total_amount, created_at, paid_at
      `)
      .eq("checkout_token", checkoutToken)
      .eq("payment_method", "doku_checkout")
      .maybeSingle();

    if (error) throw error;
    if (!order) return jsonResponse({ error: "Pesanan untuk sesi pembayaran ini tidak ditemukan." }, 404);

    const { data: payment, error: paymentError } = await client
      .from("payments")
      .select("payment_method")
      .eq("order_id", order.id)
      .eq("provider", "doku")
      .maybeSingle();

    if (paymentError) throw paymentError;

    const { data: items, error: itemsError } = await client
      .from("order_items")
      .select("product_name,color_name,size_name,pricing_tier,quantity,unit_price,line_total")
      .eq("order_id", order.id)
      .order("created_at", { ascending: true });

    if (itemsError) throw itemsError;

    return jsonResponse({
      orderNumber: order.order_number,
      orderStatus: order.status,
      paymentStatus: order.payment_status,
      amount: Number(order.total_amount),
      paymentReconciliationRequired: order.payment_status === "refund_required",
      invoice: {
        createdAt: order.created_at,
        paidAt: order.paid_at,
        paymentMethod: payment?.payment_method || "DOKU",
        customer: {
          name: order.customer_name,
          phone: order.customer_phone,
          address: order.address_line,
          district: order.district,
          city: order.city,
          province: order.province,
          postalCode: order.postal_code,
          note: order.customer_note,
        },
        shipping: {
          provider: order.shipping_provider,
          service: order.shipping_service,
        },
        items: (items ?? []).map((item) => ({
          productName: item.product_name,
          colorName: item.color_name,
          sizeName: item.size_name,
          pricingTier: item.pricing_tier,
          quantity: Number(item.quantity),
          unitPrice: Number(item.unit_price),
          lineTotal: Number(item.line_total),
        })),
        totals: {
          subtotal: Number(order.subtotal_amount),
          campaignDiscount: Number(order.campaign_discount_amount ?? 0),
          discount: Number(order.discount_amount ?? 0),
          packaging: Number(order.packaging_fee),
          shipping: order.shipping_fee == null ? null : Number(order.shipping_fee),
          total: Number(order.total_amount),
        },
      },
    });
  } catch (error) {
    console.error("DOKU payment status lookup failed:", error instanceof Error ? error.message : "unknown error");
    return jsonResponse({ error: "Status pembayaran belum dapat diperiksa. Coba lagi beberapa saat." }, 500);
  }
});
