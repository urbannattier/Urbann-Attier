import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-api-version, x-supabase-auth-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
};

const RAJAONGKIR_BASE_URL = "https://rajaongkir.komerce.id/api/v1";
const ORIGIN_POSTAL_CODE = "40914";
const ORIGIN_VILLAGE = "cingcin";
const ORIGIN_DISTRICT = "soreang";
const ALLOWED_COURIERS = new Set(["jnt", "jne", "sicepat", "spx", "lion"]);

type Location = {
  id: number;
  subdistrict_name?: string;
  district_name?: string;
  zip_code?: string;
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

function getErrorMessage(error: unknown) {
  if (error instanceof Error && error.message) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message;
  }
  return "Pembayaran belum dapat disiapkan.";
}

function normalize(value: unknown) {
  return String(value ?? "").trim().toLocaleLowerCase("id-ID");
}

async function callRajaOngkir(path: string, init: RequestInit = {}) {
  const apiKey = Deno.env.get("RAJAONGKIR_API_KEY");
  if (!apiKey) throw new Error("Kunci API ongkir belum tersedia di Supabase Secrets.");
  const response = await fetch(`${RAJAONGKIR_BASE_URL}${path}`, {
    ...init,
    headers: {
      key: apiKey,
      ...(init.body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      ...init.headers,
    },
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || result?.meta?.status === "error") {
    throw new Error(typeof result?.meta?.message === "string"
      ? result.meta.message
      : "Tarif pengiriman tidak dapat diverifikasi ulang.");
  }
  return result;
}

async function findShippingRate(destinationId: number, weightGrams: number, courierCode: string, serviceName: string) {
  if (!ALLOWED_COURIERS.has(courierCode)) throw new Error("Ekspedisi yang dipilih tidak didukung.");

  const originParams = new URLSearchParams({ search: ORIGIN_POSTAL_CODE, limit: "20", offset: "0" });
  const originResult = await callRajaOngkir(`/destination/domestic-destination?${originParams}`);
  const originLocations: Location[] = Array.isArray(originResult?.data) ? originResult.data : [];
  const origin = originLocations.find((location) =>
    String(location.zip_code ?? "").trim() === ORIGIN_POSTAL_CODE
    && normalize(location.subdistrict_name).includes(ORIGIN_VILLAGE)
    && normalize(location.district_name).includes(ORIGIN_DISTRICT)
  );
  if (!origin || !Number.isInteger(Number(origin.id))) {
    throw new Error("Lokasi asal toko belum dapat dicocokkan dengan RajaOngkir.");
  }

  const params = new URLSearchParams({
    origin: String(origin.id),
    destination: String(destinationId),
    weight: String(weightGrams),
    courier: [...ALLOWED_COURIERS].join(":"),
    price: "lowest",
  });
  const result = await callRajaOngkir("/calculate/domestic-cost", { method: "POST", body: params.toString() });
  const rates = Array.isArray(result?.data) ? result.data : [];
  const match = rates.find((rate: Record<string, unknown>) =>
    normalize(rate.code) === courierCode && normalize(rate.service) === normalize(serviceName)
  );
  const fee = Number(match?.cost);
  if (!match || !Number.isSafeInteger(fee) || fee < 0) {
    throw new Error("Tarif layanan berubah atau tidak tersedia. Silakan cek ongkir kembali.");
  }
  return {
    code: courierCode,
    courier: String(match.name ?? courierCode),
    service: String(match.service ?? serviceName),
    description: String(match.description ?? ""),
    cost: fee,
    estimate: String(match.etd ?? ""),
  };
}

function getServiceClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) throw new Error("Konfigurasi server Supabase belum tersedia.");
  return createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

const encoder = new TextEncoder();

function encodeBase64(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function sha256Base64(value: string) {
  return encodeBase64(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value))));
}

async function createDokuSignature(secretKey: string, canonical: string) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secretKey), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(canonical));
  return `HMACSHA256=${encodeBase64(new Uint8Array(signature))}`;
}

function getDokuCallbackUrl(originHeader: string | null) {
  const production = Deno.env.get("DOKU_ENVIRONMENT") === "production";
  const configuredCallbackUrl = Deno.env.get("DOKU_CALLBACK_URL")?.trim()
    || (production ? "https://urbannattier.com/checkout.html?payment_return=doku" : "");

  if (!production && originHeader) {
    try {
      const origin = new URL(originHeader).origin;
      const localPreviewOrigins = new Set([
        "http://127.0.0.1:5502",
        "http://localhost:5502",
      ]);
      if (localPreviewOrigins.has(origin)) {
        return `${origin}/checkout.html?payment_return=doku`;
      }
    } catch {
      // Ignore an invalid browser Origin and use the configured callback URL.
    }
  }

  return configuredCallbackUrl;
}

async function requestDokuCheckout(
  order: Record<string, unknown>,
  paymentId: string,
  client: ReturnType<typeof getServiceClient>,
  originHeader: string | null,
) {
  const clientId = Deno.env.get("DOKU_CLIENT_ID");
  const secretKey = Deno.env.get("DOKU_SECRET_KEY");
  if (!clientId || !secretKey) throw new Error("Kredensial DOKU belum tersedia di Supabase Secrets.");

  const existingUrl = typeof order.payment_reference === "string" ? order.payment_reference : "";
  if (existingUrl) return existingUrl;

  const { data: items, error: itemsError } = await client
    .from("order_items")
    .select("product_name,color_name,size_name,quantity,unit_price,line_total")
    .eq("order_id", String(order.order_id));
  if (itemsError) throw itemsError;

  const discountAmount = Number(order.discount_amount ?? 0);
  const discountBaseAmount = Number(order.discount_base_amount ?? 0);
  const campaignDiscountAmount = Number(order.campaign_discount_amount ?? 0);
  const merchandiseTotal = (items ?? []).reduce((sum, item) => {
    const lineTotal = Number(item.line_total);
    const unitPrice = Number(item.unit_price);
    const quantity = Number(item.quantity);
    if (!Number.isSafeInteger(lineTotal) || !Number.isSafeInteger(unitPrice)
      || !Number.isSafeInteger(quantity) || quantity < 1 || unitPrice * quantity !== lineTotal) {
      throw new Error("Rincian harga produk pesanan tidak valid.");
    }
    return sum + lineTotal;
  }, 0);

  const amount = Number(order.amount);
  const packagingFee = Number(order.packaging_fee ?? 0);
  const shippingFee = Number(order.shipping_fee ?? 0);
  if (!Number.isSafeInteger(amount) || amount < 1
    || !Number.isSafeInteger(campaignDiscountAmount) || campaignDiscountAmount < 0 || campaignDiscountAmount > merchandiseTotal
    || (discountAmount > 0 && discountBaseAmount <= 0)
    || (discountAmount > 0 && discountBaseAmount !== merchandiseTotal - campaignDiscountAmount)
    || merchandiseTotal - campaignDiscountAmount - discountAmount + packagingFee + shippingFee !== amount) {
    throw new Error("Rincian pembayaran dan total pesanan tidak sesuai. Hubungi admin.");
  }

  const requestId = crypto.randomUUID();
  const requestTimestamp = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const requestTarget = "/checkout/v1/payment";
  const production = Deno.env.get("DOKU_ENVIRONMENT") === "production";
  const callbackUrl = getDokuCallbackUrl(originHeader);
  if (!callbackUrl) throw new Error("DOKU_CALLBACK_URL harus diisi dengan URL checkout staging saat menggunakan Sandbox.");
  const callback = new URL(callbackUrl);
  const localSandboxCallback = !production
    && callback.protocol === "http:"
    && ["localhost", "127.0.0.1"].includes(callback.hostname);
  if ((callback.protocol !== "https:" && !localSandboxCallback)
    || callback.searchParams.get("payment_return") !== "doku") {
    throw new Error("Callback DOKU harus HTTPS, kecuali localhost untuk Sandbox, dan menyertakan payment_return=doku.");
  }
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  if (!supabaseUrl) throw new Error("Konfigurasi server Supabase belum tersedia.");
  const notificationUrl = new URL("/functions/v1/doku-notification", supabaseUrl).toString();
  const payload = {
    order: {
      amount,
      invoice_number: String(order.order_number),
      currency: "IDR",
      callback_url: callbackUrl,
      callback_url_result: callbackUrl,
      auto_redirect: true,
    },
    payment: { payment_due_date: 60 },
    additional_info: {
      override_notification_url: notificationUrl,
    },
  };
  const body = JSON.stringify(payload);
  const digest = await sha256Base64(body);
  const canonical = `Client-Id:${clientId}\nRequest-Id:${requestId}\nRequest-Timestamp:${requestTimestamp}\nRequest-Target:${requestTarget}\nDigest:${digest}`;
  const signature = await createDokuSignature(secretKey, canonical);
  const endpoint = production ? "https://api.doku.com" : "https://api-sandbox.doku.com";
  const response = await fetch(`${endpoint}${requestTarget}`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "Client-Id": clientId,
      "Request-Id": requestId,
      "Request-Timestamp": requestTimestamp,
      Signature: signature,
    },
    body,
  });
  const responseBody = await response.text();
  let result: Record<string, unknown> | null = null;
  try {
    result = JSON.parse(responseBody) as Record<string, unknown>;
  } catch {
    // Keep provider response parsing defensive.
  }
  const responseData = result?.response as Record<string, unknown> | undefined;
  const payment = responseData?.payment as Record<string, unknown> | undefined;
  const paymentUrl = typeof payment?.url === "string" ? payment.url : "";
  const messages = Array.isArray(result?.message) ? result.message.map(String).join("; ") : "";
  if (!response.ok || !paymentUrl) {
    console.error("DOKU Checkout request rejected:", response.status, messages || responseBody.slice(0, 400));
    throw new Error(`DOKU belum dapat menyiapkan pembayaran (HTTP ${response.status}). ${messages}`.trim());
  }
  const parsedUrl = new URL(paymentUrl);
  if (parsedUrl.protocol !== "https:"
    || (parsedUrl.hostname !== "doku.com" && !parsedUrl.hostname.endsWith(".doku.com"))) {
    throw new Error("Alamat halaman pembayaran yang diterima dari DOKU tidak valid.");
  }

  const { error: saveError } = await client.rpc("save_doku_checkout_url", {
    p_payment_id: paymentId,
    p_checkout_url: paymentUrl,
    p_request_id: requestId,
  });
  if (saveError) throw new Error("Halaman pembayaran dibuat, tetapi belum berhasil disimpan. Hubungi admin sebelum mencoba lagi.");
  return paymentUrl;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return jsonResponse({ error: "Metode permintaan tidak didukung." }, 405);

  try {
    const body = await request.json();
    const checkoutToken = String(body?.checkoutToken ?? "");
    const customer = body?.customer;
    const items = body?.items;
    const shipping = body?.shipping;
    const memberAccessToken = String(body?.memberAccessToken ?? "").trim();
    const affiliateAttributionToken = String(body?.affiliateAttributionToken ?? "").trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(checkoutToken)) {
      return jsonResponse({ error: "Sesi checkout tidak valid. Muat ulang halaman." }, 400);
    }
    if (!customer || typeof customer !== "object" || !Array.isArray(items) || !items.length || items.length > 30) {
      return jsonResponse({ error: "Data pesanan belum lengkap." }, 400);
    }
    if (affiliateAttributionToken && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(affiliateAttributionToken)) {
      return jsonResponse({ error: "Data referral tidak valid. Muat ulang halaman lalu coba lagi." }, 400);
    }
    const destinationId = Number(shipping?.destinationId);
    const weightGrams = Number(shipping?.weightGrams);
    const courierCode = normalize(shipping?.code);
    const serviceName = String(shipping?.service ?? "").trim();
    items.forEach((item: Record<string, unknown>) => {
      const quantity = Number(item?.quantity);
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1000) throw new Error("Jumlah produk tidak valid.");
    });
    if (!Number.isInteger(destinationId) || destinationId <= 0 || !Number.isInteger(weightGrams) || weightGrams < 1 || weightGrams > 200000 || !serviceName) {
      return jsonResponse({ error: "Pilih wilayah dan layanan pengiriman yang valid." }, 400);
    }

    const itemProductIds = items.map((item: Record<string, unknown>) => Number(item?.product_id));
    if (itemProductIds.some((productId: number) => !Number.isInteger(productId) || productId <= 0)) {
      return jsonResponse({ error: "Produk pada pesanan tidak valid." }, 400);
    }
    const client = getServiceClient();
    const uniqueProductIds = [...new Set(itemProductIds)];
    const { data: shippingProducts, error: shippingProductsError } = await client.from("products")
      .select("id, shipping_weight_grams").in("id", uniqueProductIds);
    if (shippingProductsError) throw shippingProductsError;
    const shippingWeightByProductId = new Map((shippingProducts || []).map((product) => [
      Number(product.id), Number(product.shipping_weight_grams) || 500,
    ]));
    if (shippingWeightByProductId.size !== uniqueProductIds.length) {
      return jsonResponse({ error: "Produk pada pesanan sudah tidak tersedia. Muat ulang keranjang." }, 400);
    }
    const expectedWeight = items.reduce((sum: number, item: Record<string, unknown>, index: number) => {
      const productId = itemProductIds[index];
      const quantity = Number(item.quantity);
      return sum + quantity * (shippingWeightByProductId.get(productId) || 500);
    }, 0);
    if (weightGrams !== expectedWeight) {
      return jsonResponse({ error: "Berat paket berubah. Hitung ulang ongkir sebelum membayar." }, 400);
    }

    const verifiedRate = await findShippingRate(destinationId, weightGrams, courierCode, serviceName);
    let customerId: string | null = null;
    if (memberAccessToken) {
      const { data: authData, error: authError } = await client.auth.getUser(memberAccessToken);
      if (authError || !authData.user) return jsonResponse({ error: "Sesi akun tidak valid. Masuk kembali sebelum membayar." }, 401);
      customerId = authData.user.id;
    }
    const { data: result, error } = await client.rpc("prepare_doku_order", {
      p_checkout_token: checkoutToken,
      p_customer: affiliateAttributionToken
        ? { ...customer, affiliate_attribution_token: affiliateAttributionToken }
        : customer,
      p_items: items,
      p_shipping: {
        destination_id: destinationId,
        weight_grams: weightGrams,
        provider_code: verifiedRate.code,
        service: verifiedRate.service,
        fee: verifiedRate.cost,
      },
      p_customer_id: customerId,
    });
    if (error) throw error;
    if (!result?.payment_id || !result?.order_id || !result?.order_number) {
      throw new Error("Pesanan belum mendapat data pembayaran dari database.");
    }

    const whatsappOptIn = customer.whatsapp_notifications_opt_in === true;
    const consentUpdate: Record<string, unknown> = {
      whatsapp_notifications_opt_in: whatsappOptIn,
    };
    if (whatsappOptIn) {
      consentUpdate.whatsapp_consent_at = new Date().toISOString();
      consentUpdate.whatsapp_unsubscribed_at = null;
    }
    const { error: consentError } = await client.from("orders").update(consentUpdate).eq("id", result.order_id);
    if (consentError) throw consentError;

    const { data: order, error: orderError } = await client
      .from("orders")
      .select("id,order_number,customer_name,customer_phone,address_line,city,postal_code,packaging_fee,shipping_fee,shipping_provider,total_amount,campaign_discount_amount,campaign_discount_percent,discount_amount,discount_base_amount,discount_percent,discount_order_number,discount_tokens_remaining,status,payment_status")
      .eq("id", result.order_id)
      .single();
    if (orderError) throw orderError;
    if (order.status === "cancelled" || order.payment_status === "paid") {
      throw new Error("Pesanan ini sudah tidak dapat dibayar. Perbarui checkout dan buat pesanan baru.");
    }

    const preparedOrder: Record<string, unknown> = {
      ...result,
      amount: Number(order.total_amount),
      packaging_fee: Number(order.packaging_fee),
      shipping_fee: Number(order.shipping_fee),
      shipping_provider: order.shipping_provider,
      campaign_discount_amount: Number(order.campaign_discount_amount ?? 0),
      campaign_discount_percent: Number(order.campaign_discount_percent ?? 0),
      discount_amount: Number(order.discount_amount ?? 0),
      discount_base_amount: Number(order.discount_base_amount ?? 0),
      discount_tokens_remaining: order.discount_tokens_remaining == null ? null : Number(order.discount_tokens_remaining),
      customer: {
        name: order.customer_name,
        phone: order.customer_phone,
        address: order.address_line,
        city: order.city,
        postal_code: order.postal_code,
      },
    };

    const { data: payment, error: paymentError } = await client
      .from("payments")
      .select("payment_reference")
      .eq("id", result.payment_id)
      .single();
    if (paymentError) throw paymentError;
    preparedOrder.payment_reference = payment?.payment_reference;

    const paymentUrl = await requestDokuCheckout(
      preparedOrder,
      String(result.payment_id),
      client,
      request.headers.get("origin"),
    );
    return jsonResponse({
      orderNumber: result.order_number,
      paymentUrl,
      amount: preparedOrder.amount,
      formattedAmount: new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(Number(preparedOrder.amount)),
      campaignDiscountAmount: Number(order.campaign_discount_amount ?? 0),
      campaignDiscountPercent: Number(order.campaign_discount_percent ?? 0),
      discountAmount: Number(order.discount_amount ?? 0),
      discountPercent: Number(order.discount_percent ?? 0),
      discountOrderNumber: order.discount_order_number == null ? null : Number(order.discount_order_number),
      discountTokensRemaining: order.discount_tokens_remaining == null ? null : Number(order.discount_tokens_remaining),
    });
  } catch (error) {
    const message = getErrorMessage(error);
    console.error("create-doku-payment failed:", message);
    return jsonResponse({ error: message }, 400);
  }
});
