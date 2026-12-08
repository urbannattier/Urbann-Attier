import { withSupabase } from "npm:@supabase/server@1";

const MEASUREMENT_ID = "G-YT655LW0FP";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

export default {
  fetch: withSupabase({ auth: "secret" }, async (request, ctx) => {
    if (request.method !== "POST") {
      return jsonResponse({ error: "Method not allowed." }, 405);
    }

    const apiSecret = Deno.env.get("GA4_MEASUREMENT_PROTOCOL_API_SECRET");
    if (!apiSecret) {
      return jsonResponse({ error: "Konfigurasi server Analytics belum lengkap." }, 500);
    }

    let eventId = "";
    const client = ctx.supabaseAdmin;

    try {
      const payload = await request.json();
      eventId = String(payload?.record?.id ?? "");
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(eventId)) {
        return jsonResponse({ error: "Notifikasi pembelian tidak valid." }, 400);
      }

      const { data: claimed, error: claimError } = await client.rpc(
        "claim_ga4_purchase_event",
        { p_event_id: eventId },
      );
      if (claimError) throw claimError;
      if (!claimed) return jsonResponse({ status: "already_processed" });

      const { data: event, error: eventError } = await client
        .from("ga4_purchase_outbox")
        .select("order_id")
        .eq("id", eventId)
        .single();
      if (eventError) throw eventError;

      const { data: order, error: orderError } = await client
        .from("orders")
        .select("id,order_number,payment_status,ga_client_id,ga_session_id,subtotal_amount,discount_amount,shipping_fee")
        .eq("id", event.order_id)
        .single();
      if (orderError) throw orderError;
      if (order.payment_status !== "paid") {
        throw new Error("Pesanan belum tercatat lunas di database.");
      }
      if (!order.ga_client_id || !order.ga_session_id) {
        throw new Error("ID sesi Analytics tidak tersedia untuk pesanan ini.");
      }

      const { data: items, error: itemsError } = await client
        .from("order_items")
        .select("product_id,product_name,color_name,size_name,quantity,unit_price")
        .eq("order_id", event.order_id);
      if (itemsError) throw itemsError;
      if (!items?.length) throw new Error("Rincian produk pesanan tidak tersedia.");

      const productRevenue = Math.max(
        Number(order.subtotal_amount) - Number(order.discount_amount || 0),
        0,
      );
      const gaEvent = {
        name: "purchase",
        params: {
          transaction_id: order.order_number,
          currency: "IDR",
          value: productRevenue,
          ...(Number(order.discount_amount || 0) > 0
            ? { discount: Number(order.discount_amount) }
            : {}),
          ...(Number(order.shipping_fee || 0) > 0
            ? { shipping: Number(order.shipping_fee) }
            : {}),
          session_id: Number(order.ga_session_id),
          engagement_time_msec: 1,
          items: items.map((item) => ({
            item_id: item.product_id == null ? String(item.product_name) : String(item.product_id),
            item_name: String(item.product_name),
            item_variant: [item.color_name, item.size_name].filter(Boolean).join(" / "),
            price: Number(item.unit_price),
            quantity: Number(item.quantity),
          })),
        },
      };

      const response = await fetch(
        `https://www.google-analytics.com/mp/collect?measurement_id=${MEASUREMENT_ID}&api_secret=${encodeURIComponent(apiSecret)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ client_id: order.ga_client_id, events: [gaEvent] }),
        },
      );
      if (!response.ok) {
        throw new Error(`Google Analytics menolak event pembelian (HTTP ${response.status}).`);
      }

      const { error: finishError } = await client.rpc("finish_ga4_purchase_event", {
        p_event_id: eventId,
        p_success: true,
        p_error: null,
      });
      if (finishError) throw finishError;
      return jsonResponse({ status: "sent", transaction_id: order.order_number });
    } catch (error) {
      const message = error instanceof Error
        ? error.message
        : "Pengiriman event Analytics gagal.";
      if (eventId) {
        try {
          await client.rpc("finish_ga4_purchase_event", {
            p_event_id: eventId,
            p_success: false,
            p_error: message.slice(0, 500),
          });
        } catch {
          // Keep the original analytics error if recording its failure also fails.
        }
      }
      console.error("ga4-purchase failed:", message);
      return jsonResponse({ error: message }, 500);
    }
  }),
};
