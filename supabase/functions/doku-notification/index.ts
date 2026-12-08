import { createClient } from "npm:@supabase/supabase-js@2";

const encoder = new TextEncoder();
const DOKU_NOTIFICATION_PATH = "/functions/v1/doku-notification";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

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

function constantTimeEqual(left: string, right: string) {
  if (left.length !== right.length) return false;
  let result = 0;
  for (let index = 0; index < left.length; index++) result |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return result === 0;
}

Deno.serve(async (request) => {
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);

  try {
    const clientId = Deno.env.get("DOKU_CLIENT_ID");
    const secretKey = Deno.env.get("DOKU_SECRET_KEY");
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!clientId || !secretKey || !supabaseUrl || !serviceRoleKey) {
      throw new Error("DOKU notification configuration is missing.");
    }

    const rawBody = await request.text();
    const receivedClientId = request.headers.get("Client-Id") ?? "";
    const requestId = request.headers.get("Request-Id") ?? "";
    const requestTimestamp = request.headers.get("Request-Timestamp") ?? "";
    const receivedSignature = request.headers.get("Signature") ?? "";
    if (receivedClientId !== clientId || !requestId || !requestTimestamp || !receivedSignature) {
      return jsonResponse({ error: "Invalid notification headers." }, 401);
    }

    const digest = await sha256Base64(rawBody);
    const canonical = `Client-Id:${receivedClientId}\nRequest-Id:${requestId}\nRequest-Timestamp:${requestTimestamp}\nRequest-Target:${DOKU_NOTIFICATION_PATH}\nDigest:${digest}`;
    const expectedSignature = await createDokuSignature(secretKey, canonical);
    if (!constantTimeEqual(receivedSignature, expectedSignature)) {
      console.warn("DOKU notification signature validation failed.", { requestId });
      return jsonResponse({ error: "Invalid notification signature." }, 401);
    }

    let body: Record<string, unknown>;
    try {
      body = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      return jsonResponse({ error: "Invalid notification body." }, 400);
    }
    const order = body.order as Record<string, unknown> | undefined;
    const transaction = body.transaction as Record<string, unknown> | undefined;
    const channel = body.channel as Record<string, unknown> | undefined;
    const service = body.service as Record<string, unknown> | undefined;
    const orderNumber = String(order?.invoice_number ?? "");
    const transactionStatus = String(transaction?.status ?? "").trim().toUpperCase();
    const amount = Number(order?.amount);
    const transactionId = String(transaction?.original_request_id ?? requestId);
    if (!orderNumber || !transactionStatus || !Number.isFinite(amount) || amount < 0) {
      return jsonResponse({ error: "Incomplete notification data." }, 400);
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await supabase.rpc("apply_doku_notification", {
      p_order_number: orderNumber,
      p_transaction_id: transactionId,
      p_transaction_status: transactionStatus,
      p_amount: amount,
      p_payment_method: String(channel?.id ?? service?.id ?? ""),
    });
    if (error) throw error;

    return jsonResponse({ status: "ok", result: data });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Notification processing failed.";
    console.error("DOKU notification processing failed:", message);
    return jsonResponse({ error: "Notification could not be processed." }, 500);
  }
});
