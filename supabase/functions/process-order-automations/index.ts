import { createClient } from "npm:@supabase/supabase-js@2";

type ServiceClient = ReturnType<typeof createClient<any>>;

const TRACKING_INTERVAL_MS = 30 * 60 * 1000;
const MAX_MESSAGE_ATTEMPTS = 8;

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

function constantTimeEqual(left: string, right: string) {
  if (left.length !== right.length) return false;
  let result = 0;
  for (let index = 0; index < left.length; index++) result |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return result === 0;
}

function normalizePhone(value: unknown) {
  let digits = String(value ?? "").replace(/\D/g, "");
  if (digits.startsWith("0062")) digits = digits.slice(2);
  else if (digits.startsWith("0")) digits = `62${digits.slice(1)}`;
  else if (digits.startsWith("8")) digits = `62${digits}`;
  return /^62\d{8,13}$/.test(digits) ? digits : "";
}

function formatRupiah(value: unknown) {
  const amount = Number(value);
  return Number.isSafeInteger(amount)
    ? new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(amount)
    : "nominal belum tersedia";
}

function courierCode(value: unknown) {
  const name = String(value ?? "").trim().toLowerCase().replace(/[^a-z]/g, "");
  if (name.includes("sicepat")) return "sicepat";
  if (name.includes("jne")) return "jne";
  if (name.includes("jnt")) return "jnt";
  if (name.includes("spx")) return "spx";
  if (name.includes("lion")) return "lion";
  return "";
}

function renderEventMessage(eventType: string, eventData: Record<string, unknown>, order: Record<string, unknown>) {
  const method = String(eventData.payment_method ?? order.payment_method ?? "").trim();
  const reason = String(eventData.reason ?? "").trim();
  const provider = String(eventData.provider ?? order.shipping_provider ?? "kurir").trim();
  const trackingNumber = String(eventData.tracking_number ?? order.tracking_number ?? "").trim();
  switch (eventType) {
    case "payment_paid": return eventData.order_status === "processing"
      ? "Pembayaran telah lunas dan pesanan Anda sedang disiapkan."
      : "Pembayaran telah lunas dan pesanan Anda akan segera diproses.";
    case "payment_pending": return `Pembayaran${method ? ` melalui ${method}` : ""} masih menunggu konfirmasi dari kanal pembayaran. Bila baru saja membayar, mohon tunggu pembaruan berikutnya.${reason ? ` Info: ${reason}` : ""}`;
    case "payment_failed": return `Percobaan pembayaran${method ? ` melalui ${method}` : ""} belum berhasil. Pesanan belum otomatis dibatalkan dan Anda dapat mencoba metode pembayaran lain.${reason ? ` Alasan dari penyedia: ${reason}` : " Jika perlu, periksa kembali instruksi pembayaran atau hubungi kami."}`;
    case "payment_rejected": return eventData.order_status === "cancelled"
      ? "Pembayaran gagal atau kedaluwarsa sehingga pesanan dibatalkan. Hubungi kami jika Anda sudah membayar agar kami dapat memeriksanya."
      : "Pembayaran pesanan ini gagal atau kedaluwarsa. Hubungi kami jika Anda sudah membayar agar kami dapat memeriksanya.";
    case "payment_refunded": return "Pengembalian dana untuk pesanan ini sudah dicatat.";
    case "payment_refund_required": return "Pembayaran berhasil, tetapi pesanan memerlukan penanganan refund sebelum dapat diproses. Admin kami akan menghubungi Anda.";
    case "order_needs_confirmation": return "Pesanan Anda sudah diterima dan sedang menunggu pemeriksaan admin.";
    case "order_awaiting_payment": return "Pesanan Anda menunggu pembayaran. Buka invoice melalui tombol di bawah untuk memeriksa rinciannya.";
    case "order_processing": return "Pembayaran telah terverifikasi dan pesanan Anda sedang disiapkan.";
    case "order_shipped": return `Pesanan Anda sudah dikirim melalui ${provider}${trackingNumber ? ` dengan nomor resi ${trackingNumber}` : ""}. Kami akan mengirim pembaruan saat kurir mencatat paket terkirim.`;
    case "delivery_reported": {
      const receiver = String(eventData.pod_receiver ?? "").trim();
      return `Kurir ${provider} mencatat pesanan Anda telah terkirim${receiver ? ` dan diterima oleh ${receiver}` : ""}. Mohon buka invoice dan konfirmasi apakah paket sudah Anda terima.`;
    }
    case "order_completed": return "Terima kasih, penerimaan pesanan Anda sudah dikonfirmasi.";
    case "order_cancelled": return "Pesanan Anda telah dibatalkan. Buka invoice untuk melihat status dan hubungi admin jika memerlukan bantuan.";
    default: return "Ada pembaruan pada pesanan Anda. Buka invoice untuk melihat rincian terbaru.";
  }
}

async function sendWhatsAppMessage(event: Record<string, unknown>, order: Record<string, unknown>, items: Record<string, unknown>[]) {
  const accessToken = Deno.env.get("WHATSAPP_ACCESS_TOKEN");
  const phoneNumberId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID");
  const templateName = Deno.env.get("WHATSAPP_ORDER_UPDATE_TEMPLATE");
  const templateLanguage = Deno.env.get("WHATSAPP_TEMPLATE_LANGUAGE") || "id";
  const apiVersion = Deno.env.get("WHATSAPP_GRAPH_API_VERSION");
  if (!accessToken || !phoneNumberId || !templateName || !apiVersion) {
    throw new Error("WhatsApp Cloud API belum dikonfigurasi lengkap di Supabase Secrets.");
  }

  const phone = normalizePhone(order.customer_phone);
  if (!phone) throw new Error("Nomor WhatsApp pelanggan tidak valid.");
  if (order.whatsapp_notifications_opt_in !== true) throw new Error("Pelanggan tidak menyetujui notifikasi WhatsApp.");

  const eventData = (event.event_data && typeof event.event_data === "object")
    ? event.event_data as Record<string, unknown>
    : {};
  const invoiceToken = String(order.customer_invoice_token ?? "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(invoiceToken)) {
    throw new Error("Token invoice pelanggan tidak tersedia.");
  }
  const itemLines = items.slice(0, 8).map((item) =>
    `${String(item.product_name)} · ${String(item.color_name)} · ${String(item.size_name)} × ${Number(item.quantity)}`
  );
  const hiddenItems = items.length > 8 ? ` dan ${items.length - 8} jenis produk lainnya` : "";
  const details = [
    renderEventMessage(String(event.event_type), eventData, order),
    itemLines.length ? `Produk: ${itemLines.join("; ")}${hiddenItems}.` : "",
    `Total invoice termasuk ongkir: ${formatRupiah(order.total_amount)}.`,
    "Invoice lengkap dan konfirmasi penerimaan tersedia pada tombol Lihat invoice di bawah. Untuk menghentikan pembaruan WhatsApp pesanan ini, gunakan pilihan pada invoice.",
  ].filter(Boolean).join(" ").slice(0, 950);

  const body = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: phone,
    type: "template",
    template: {
      name: templateName,
      language: { code: templateLanguage },
      components: [{
        type: "body",
        parameters: [
          { type: "text", text: String(order.customer_name ?? "Pelanggan").slice(0, 120) },
          { type: "text", text: String(order.order_number ?? "-").slice(0, 80) },
          { type: "text", text: details },
        ],
      }, {
        type: "button",
        sub_type: "url",
        index: "0",
        parameters: [{ type: "text", text: invoiceToken }],
      }],
    },
  };

  const response = await fetch(`https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const responseBody = await response.json().catch(() => null);
  const providerMessageId = responseBody?.messages?.[0]?.id;
  if (!response.ok || !providerMessageId) {
    const providerMessage = responseBody?.error?.message;
    throw new Error(typeof providerMessage === "string" ? providerMessage.slice(0, 500) : `WhatsApp API merespons HTTP ${response.status}.`);
  }
  return String(providerMessageId);
}

async function trackShipment(order: Record<string, unknown>, client: ServiceClient) {
  const apiKey = Deno.env.get("RAJAONGKIR_API_KEY");
  if (!apiKey) throw new Error("RAJAONGKIR_API_KEY belum dikonfigurasi.");
  const code = courierCode(order.shipping_provider);
  if (!code) throw new Error(`Kurir ${String(order.shipping_provider ?? "")} tidak tersedia pada pelacakan otomatis.`);
  const phone = normalizePhone(order.customer_phone);
  if (!phone) throw new Error("Nomor penerima tidak valid untuk verifikasi resi.");

  const params = new URLSearchParams({
    awb: String(order.tracking_number),
    courier: code,
    last_phone_number: phone.slice(-5),
  });
  const response = await fetch(`https://rajaongkir.komerce.id/api/v1/track/waybill?${params}`, {
    method: "POST",
    headers: { key: apiKey },
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || result?.meta?.status === "error" || !result?.data) {
    throw new Error(String(result?.meta?.message || `Pelacakan resi merespons HTTP ${response.status}.`).slice(0, 400));
  }

  const data = result.data;
  const status = String(data?.delivery_status?.status ?? data?.summary?.status ?? "").trim();
  const manifest = Array.isArray(data?.manifest) ? data.manifest : [];
  const latest = manifest.length ? manifest[manifest.length - 1] : null;
  const eventText = [latest?.manifest_description, latest?.city_name].filter(Boolean).join(" · ").slice(0, 500);
  const delivered = data?.delivered === true || status.toUpperCase() === "DELIVERED";
  const update: Record<string, unknown> = {
    tracking_last_status: status || null,
    tracking_last_event: eventText || null,
    tracking_error: null,
  };
  if (delivered) {
    update.shipping_status = "delivered";
    update.tracking_delivered_at = order.tracking_delivered_at || new Date().toISOString();
    update.tracking_pod_receiver = String(data?.delivery_status?.pod_receiver ?? "").trim() || null;
    const podDate = String(data?.delivery_status?.pod_date ?? "").trim();
    const podTime = String(data?.delivery_status?.pod_time ?? "").trim();
    const podAt = podDate ? Date.parse(`${podDate} ${podTime}`) : Number.NaN;
    update.tracking_pod_at = Number.isFinite(podAt) ? new Date(podAt).toISOString() : null;
  }

  const { error } = await client.from("orders").update(update).eq("id", order.id).eq("shipping_status", "shipped");
  if (error) throw error;
  return { orderNumber: order.order_number, trackingStatus: status, delivered };
}

Deno.serve(async (request) => {
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);
  const expectedSecret = Deno.env.get("ORDER_AUTOMATION_SECRET");
  const receivedSecret = request.headers.get("x-order-automation-secret") ?? "";
  if (!expectedSecret || !constantTimeEqual(receivedSecret, expectedSecret)) {
    return jsonResponse({ error: "Unauthorized." }, 401);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) return jsonResponse({ error: "Server configuration is missing." }, 500);
  const client = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const summary = { trackingUpdated: 0, trackingErrors: 0 };

  try {
    const trackingCutoff = new Date(Date.now() - TRACKING_INTERVAL_MS).toISOString();
    const { data: shipments, error: shipmentsError } = await client.from("orders")
      .select("id,order_number,customer_phone,shipping_provider,shipping_service,tracking_number,shipping_status,tracking_checked_at,tracking_delivered_at")
      .eq("status", "shipped").eq("shipping_status", "shipped").not("tracking_number", "is", null)
      .or(`tracking_checked_at.is.null,tracking_checked_at.lte.${trackingCutoff}`)
      .order("tracking_checked_at", { ascending: true, nullsFirst: true }).limit(30);
    if (shipmentsError) throw shipmentsError;

    for (const shipment of shipments ?? []) {
      const now = new Date().toISOString();
      const { data: claimed, error: claimError } = await client.from("orders")
        .update({ tracking_checked_at: now })
        .eq("id", shipment.id).eq("status", "shipped").eq("shipping_status", "shipped")
        .or(`tracking_checked_at.is.null,tracking_checked_at.lte.${trackingCutoff}`)
        .select("id").maybeSingle();
      if (claimError || !claimed) continue;
      try {
        const result = await trackShipment(shipment, client);
        if (result.delivered) summary.trackingUpdated += 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : "Tracking lookup failed.";
        await client.from("orders").update({ tracking_error: message.slice(0, 400) })
          .eq("id", shipment.id).eq("shipping_status", "shipped");
        summary.trackingErrors += 1;
      }
    }
    return jsonResponse({ status: "ok", ...summary });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Order automation failed.";
    console.error("Order automation failed:", message);
    return jsonResponse({ error: "Order automation could not finish.", ...summary }, 500);
  }
});
