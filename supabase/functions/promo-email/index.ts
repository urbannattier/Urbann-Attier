import { createClient } from "npm:@supabase/supabase-js@2";

// deno-lint-ignore no-explicit-any
type ServiceClient = ReturnType<typeof createClient<any>>;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  // Keep in sync with current supabase-js browser preflight headers.
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, list-unsubscribe-post, traceparent, tracestate, baggage",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
};

type PromoRecipient = {
  user_id: string;
  email: string;
  full_name: string;
  unsubscribe_token: string;
};

const MAX_PROMO_EMAIL_RECIPIENTS = 1000;

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char] || char);
}

function validateEmailWebUrl(value: string, label: string, maxLength: number) {
  if (!value) return null;
  if (value.length > maxLength) throw new Error(`${label} terlalu panjang.`);
  let url: URL;
  try { url = new URL(value); } catch { throw new Error(`${label} harus berupa alamat website lengkap.`); }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) {
    throw new Error(`${label} harus berupa alamat website http:// atau https:// yang valid.`);
  }
  return url.href;
}

function messageHtmlWithLinks(value: string) {
  return escapeHtml(value)
    .replace(/(https?:\/\/[^\s<]+)/gi, (url) => `<a href="${url}" style="color:#74132b;text-decoration:underline">${url}</a>`)
    .replace(/\r?\n/g, "<br>");
}

function unsubscribePage(message: string, actionUrl = "") {
  const confirmation = actionUrl
    ? `<form method="post" action="${escapeHtml(actionUrl)}"><button style="padding:12px 18px;border:0;border-radius:8px;background:#74132b;color:white;font-weight:bold;cursor:pointer">Berhenti berlangganan</button></form>`
    : "";
  return new Response(`<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="referrer" content="no-referrer"><title>Preferensi email Urbann Attier</title><body style="margin:0;padding:40px 16px;background:#f5f2ed;color:#201d18;font:16px Arial,sans-serif"><main style="max-width:560px;margin:auto;padding:32px;border:1px solid #e8e1d6;border-radius:16px;background:#fffdfa"><h1 style="font-family:Georgia,serif">Urbann Attier</h1><p>${escapeHtml(message)}</p>${confirmation}</main></body></html>`, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}

async function setUnsubscribed(serviceClient: ServiceClient, token: string) {
  if (!/^[0-9a-f-]{36}$/i.test(token)) return false;
  const { data, error } = await serviceClient.rpc("unsubscribe_customer_email_marketing", { p_token: token });
  if (error) throw error;
  return Boolean(data);
}

async function requireAdmin(request: Request, serviceClient: ServiceClient) {
  const authorization = request.headers.get("Authorization") || "";
  const accessToken = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!accessToken) throw new Error("Masuk sebagai admin terlebih dahulu.");
  const { data: userResult, error: userError } = await serviceClient.auth.getUser(accessToken);
  if (userError || !userResult.user) throw new Error("Sesi admin tidak valid. Masuk kembali.");
  const { data: admin, error: adminError } = await serviceClient.from("admin_users")
    .select("is_active").eq("user_id", userResult.user.id).maybeSingle();
  if (adminError) throw adminError;
  if (!admin?.is_active) throw new Error("Akses admin aktif diperlukan.");
  return userResult.user;
}

async function requireSignedInUser(request: Request, serviceClient: ServiceClient) {
  const authorization = request.headers.get("Authorization") || "";
  const accessToken = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!accessToken) throw new Error("Masuk ke akun terlebih dahulu.");
  const { data, error } = await serviceClient.auth.getUser(accessToken);
  if (error || !data.user) throw new Error("Sesi akun tidak valid. Masuk kembali.");
  return data.user;
}

async function sendAffiliateEmail(serviceClient: ServiceClient, userId: string, event: "application_received" | "approved" | "rejected", name: string, email: string) {
  const resendKey = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("PROMO_FROM_EMAIL");
  if (!resendKey || !from) throw new Error("Layanan email belum dikonfigurasi (RESEND_API_KEY/PROMO_FROM_EMAIL).");

  const subject = event === "application_received"
    ? "Pengajuan affiliate Urbann Attier sedang ditinjau"
    : event === "approved"
      ? "Pengajuan affiliate Urbann Attier disetujui"
      : "Pembaruan pengajuan affiliate Urbann Attier";
  const content = event === "application_received"
    ? "Pengajuan Anda telah kami terima. Proses peninjauan admin membutuhkan waktu maksimal 2 × 24 jam (48 jam). Hasilnya akan kami kabarkan melalui email yang Anda daftarkan."
    : event === "approved"
      ? "Kabar baik! Pengajuan affiliate Anda telah disetujui. Silakan masuk ke akun affiliate Urbann Attier untuk melihat dashboard dan link referral Anda."
      : "Pengajuan affiliate Anda belum dapat kami setujui saat ini. Silakan masuk ke akun affiliate Urbann Attier untuk melihat status dan catatan dari admin.";

  const { data: notification, error: notificationError } = await serviceClient.from("affiliate_email_notifications")
    .insert({ user_id: userId, event_type: event, status: "sending" })
    .select("id").maybeSingle();
  let notificationId = notification?.id;
  if (notificationError?.code === "23505") {
    const { data: existing, error } = await serviceClient.from("affiliate_email_notifications")
      .select("id,status").eq("user_id", userId).eq("event_type", event).maybeSingle();
    if (error) throw error;
    if (existing?.status === "sent" || existing?.status === "sending") return { alreadySent: true };
    if (existing) {
      const { data: retry, error: retryError } = await serviceClient.from("affiliate_email_notifications")
        .update({ status: "sending", error_message: null }).eq("id", existing.id).select("id").single();
      if (retryError) throw retryError;
      notificationId = retry.id;
    }
  } else if (notificationError) throw notificationError;

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `urbann-affiliate-${userId}-${event}`,
      },
      body: JSON.stringify({
        from,
        to: [email],
        subject,
        html: `<div style="max-width:640px;margin:0 auto;padding:28px 20px;color:#201d18;font:16px/1.7 Arial,sans-serif"><p style="color:#a78043;font:700 18px Georgia,serif">Urbann Attier</p><p>Halo ${escapeHtml(name || "Affiliate")},</p><p><strong>${escapeHtml(subject)}</strong></p><p>${escapeHtml(content)}</p><p>Salam,<br>Tim Urbann Attier</p></div>`,
        text: `Halo ${name || "Affiliate"},\n\n${subject}\n\n${content}\n\nSalam,\nTim Urbann Attier`,
      }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(String(result?.message || result?.error || "Penyedia email menolak pengiriman."));
    if (notificationId) {
      const { error } = await serviceClient.from("affiliate_email_notifications").update({ status: "sent", provider_id: result?.id || null, sent_at: new Date().toISOString() }).eq("id", notificationId);
      if (error) console.error("Catatan email affiliate gagal diperbarui:", error.message);
    }
    return { sent: true };
  } catch (error) {
    if (notificationId) {
      const message = error instanceof Error ? error.message.slice(0, 500) : "Pengiriman email gagal.";
      const { error: updateError } = await serviceClient.from("affiliate_email_notifications").update({ status: "failed", error_message: message }).eq("id", notificationId);
      if (updateError) console.error("Status gagal email affiliate tidak tersimpan:", updateError.message);
    }
    throw error;
  }
}

async function loadRecipients(serviceClient: ServiceClient) {
  const { data, error } = await serviceClient.rpc("service_promo_email_recipients");
  if (error) throw error;
  return (data || []) as PromoRecipient[];
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const url = new URL(request.url);
  const actionFromUrl = url.searchParams.get("action");
  const serviceUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!serviceUrl || !serviceKey) return jsonResponse({ error: "Konfigurasi Supabase server belum lengkap." }, 500);
  const serviceClient = createClient(serviceUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  if (actionFromUrl === "unsubscribe" && ["GET", "POST"].includes(request.method)) {
    let token = url.searchParams.get("token") || "";
    if (request.method === "POST") {
      const form = new URLSearchParams(await request.text());
      token ||= form.get("token") || "";
    }
    try {
      if (request.method === "POST") {
        await setUnsubscribed(serviceClient, token);
        if (request.headers.get("List-Unsubscribe-Post") === "List-Unsubscribe=One-Click") {
          return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
        }
        return unsubscribePage("Anda sudah berhenti menerima email promosi Urbann Attier. Anda tetap dapat berbelanja seperti biasa.");
      }
      const actionUrl = `${url.origin}${url.pathname}?action=unsubscribe&token=${encodeURIComponent(token)}`;
      return unsubscribePage("Anda menerima informasi promo karena pernah menyetujuinya. Klik tombol berikut untuk berhenti berlangganan.", actionUrl);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Tautan berhenti berlangganan belum dapat diproses.";
      return unsubscribePage(message);
    }
  }

  if (request.method !== "POST") return jsonResponse({ error: "Metode permintaan tidak didukung." }, 405);
  try {
    const body = await request.json();
    const action = String(body?.action || "");

    if (["affiliate_application_received", "affiliate_decision"].includes(action)) {
      let targetUserId: string;
      let event: "application_received" | "approved" | "rejected";
      let name = "";
      if (action === "affiliate_application_received") {
        const user = await requireSignedInUser(request, serviceClient);
        targetUserId = user.id;
        event = "application_received";
        const { data: profile, error } = await serviceClient.from("affiliate_profiles")
          .select("full_name,status").eq("user_id", user.id).maybeSingle();
        if (error) throw error;
        if (!profile || profile.status !== "pending" || !user.email) throw new Error("Pengajuan pending atau email akun tidak ditemukan.");
        name = profile.full_name || "";
        const result = await sendAffiliateEmail(serviceClient, targetUserId, event, name, user.email);
        return jsonResponse({ ok: true, ...result });
      }

      await requireAdmin(request, serviceClient);
      targetUserId = String(body?.userId || "");
      event = body?.decision === "approve" ? "approved" : body?.decision === "reject" ? "rejected" : "application_received";
      if (event === "application_received" || !/^[0-9a-f-]{36}$/i.test(targetUserId)) return jsonResponse({ error: "Keputusan affiliate tidak valid." }, 400);
      const { data: profile, error: profileError } = await serviceClient.from("affiliate_profiles")
        .select("full_name,status").eq("user_id", targetUserId).maybeSingle();
      if (profileError) throw profileError;
      const expectedStatus = event === "approved" ? "approved" : "rejected";
      if (!profile || profile.status !== expectedStatus) throw new Error("Status keputusan affiliate belum sesuai.");
      const { data: authData, error: authError } = await serviceClient.auth.admin.getUserById(targetUserId);
      if (authError) throw authError;
      if (!authData.user?.email) throw new Error("Email pendaftar tidak ditemukan.");
      const result = await sendAffiliateEmail(serviceClient, targetUserId, event, profile.full_name || "", authData.user.email);
      return jsonResponse({ ok: true, ...result });
    }

    const user = await requireAdmin(request, serviceClient);

    if (action === "preview") {
      const recipients = await loadRecipients(serviceClient);
      return jsonResponse({
        recipientCount: recipients.length,
        maximum: MAX_PROMO_EMAIL_RECIPIENTS,
        recipients: recipients.slice(0, MAX_PROMO_EMAIL_RECIPIENTS).map((recipient) => ({
          fullName: recipient.full_name,
          email: recipient.email,
        })),
      });
    }

    if (action === "history") {
      const { data, error } = await serviceClient.from("promo_email_campaigns")
        .select("id, subject, recipient_count, sent_count, failed_count, status, created_at, completed_at")
        .order("created_at", { ascending: false }).limit(20);
      if (error) throw error;
      return jsonResponse({ campaigns: data || [] });
    }

    if (action !== "send") return jsonResponse({ error: "Aksi kampanye tidak dikenali." }, 400);
    const subject = String(body?.subject || "").trim();
    const message = String(body?.message || "").trim();
    const imageUrl = validateEmailWebUrl(String(body?.imageUrl || "").trim(), "Alamat gambar", 2000);
    const buttonText = String(body?.buttonText || "").trim();
    const buttonUrl = validateEmailWebUrl(String(body?.buttonUrl || "").trim(), "Alamat tujuan tombol", 2000);
    if (subject.length < 1 || subject.length > 150) return jsonResponse({ error: "Subjek harus berisi 1–150 karakter." }, 400);
    if (message.length < 1 || message.length > 5000) return jsonResponse({ error: "Isi email harus berisi 1–5.000 karakter." }, 400);
    if (buttonText.length > 80) return jsonResponse({ error: "Teks tombol maksimal 80 karakter." }, 400);
    if (Boolean(buttonText) !== Boolean(buttonUrl)) return jsonResponse({ error: "Teks tombol dan alamat tujuan harus diisi bersama-sama." }, 400);

    const resendKey = Deno.env.get("RESEND_API_KEY");
    const from = Deno.env.get("PROMO_FROM_EMAIL");
    if (!resendKey || !from) return jsonResponse({ error: "Pasang RESEND_API_KEY dan PROMO_FROM_EMAIL pada Edge Function Secrets terlebih dahulu." }, 503);

    const recipients = await loadRecipients(serviceClient);
    if (!recipients.length) return jsonResponse({ error: "Belum ada member terverifikasi yang menyetujui email promo." }, 409);
    if (recipients.length > MAX_PROMO_EMAIL_RECIPIENTS) return jsonResponse({ error: "Jumlah penerima melebihi batas aman 1.000. Kirim dalam kampanye terpisah setelah batas ditingkatkan." }, 413);

    const { data: campaign, error: insertError } = await serviceClient.from("promo_email_campaigns").insert({
      created_by: user.id,
      subject,
      message,
      image_url: imageUrl,
      button_text: buttonText || null,
      button_url: buttonUrl,
      recipient_count: recipients.length,
      status: "sending",
    }).select("id").single();
    if (insertError) throw insertError;

    const endpoint = `${serviceUrl.replace(/\/$/, "")}/functions/v1/promo-email`;
    const formattedMessageHtml = messageHtmlWithLinks(message);
    const imageHtml = imageUrl
      ? `<p style="margin:24px 0;text-align:center"><img src="${escapeHtml(imageUrl)}" alt="${escapeHtml(subject)}" style="display:block;width:100%;max-width:600px;height:auto;margin:0 auto;border:0;border-radius:10px"></p>`
      : "";
    const buttonHtml = buttonText && buttonUrl
      ? `<p style="margin:28px 0;text-align:center"><a href="${escapeHtml(buttonUrl)}" style="display:inline-block;padding:13px 22px;border-radius:8px;background:#74132b;color:#ffffff;font-weight:bold;text-decoration:none">${escapeHtml(buttonText)}</a></p>`
      : "";
    let sentCount = 0;
    let failedCount = 0;
    const failureMessages: string[] = [];

    for (let offset = 0; offset < recipients.length; offset += 100) {
      const batch = recipients.slice(offset, offset + 100);
      const emails = batch.map((recipient) => {
        const unsubscribeUrl = `${endpoint}?action=unsubscribe&token=${encodeURIComponent(recipient.unsubscribe_token)}`;
        const greeting = recipient.full_name ? `Halo ${escapeHtml(recipient.full_name)},` : "Halo,";
        const textMessage = `${message}${buttonUrl ? `\n\n${buttonText}: ${buttonUrl}` : ""}${imageUrl ? `\n\nGambar: ${imageUrl}` : ""}`;
        return {
          from,
          to: [recipient.email],
          subject,
          html: `<div style="max-width:640px;margin:0 auto;padding:28px 20px;color:#201d18;font:16px/1.7 Arial,sans-serif"><p style="color:#a78043;font:700 14px Georgia,serif">Urbann Attier</p><p>${greeting}</p>${imageHtml}<p>${formattedMessageHtml}</p>${buttonHtml}<hr style="border:0;border-top:1px solid #e8e1d6;margin:28px 0"><p style="color:#77716a;font-size:12px">Anda menerima email ini karena menyetujui informasi promo melalui akun Urbann Attier. <a href="${unsubscribeUrl}">Berhenti berlangganan</a>.</p></div>`,
          text: `${recipient.full_name ? `Halo ${recipient.full_name},\n\n` : "Halo,\n\n"}${textMessage}\n\nAnda menerima email ini karena menyetujui informasi promo melalui akun Urbann Attier. Berhenti berlangganan: ${unsubscribeUrl}`,
          headers: {
            "List-Unsubscribe": `<${unsubscribeUrl}>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          },
        };
      });

      try {
        const response = await fetch("https://api.resend.com/emails/batch", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${resendKey}`,
            "Content-Type": "application/json",
            "Idempotency-Key": `urbann-promo-${campaign.id}-${offset}`,
          },
          body: JSON.stringify(emails),
        });
        const result = await response.json().catch(() => ({}));
        const ids = Array.isArray(result?.data) ? result.data : [];
        if (!response.ok || ids.length !== batch.length) {
          failedCount += batch.length;
          failureMessages.push(String(result?.message || result?.error || `Batch ${Math.floor(offset / 100) + 1} ditolak oleh layanan email.`).slice(0, 220));
        } else {
          sentCount += ids.length;
        }
      } catch (error) {
        failedCount += batch.length;
        failureMessages.push(error instanceof Error ? error.message.slice(0, 220) : "Gangguan jaringan saat menghubungi layanan email.");
      }
    }

    const status = sentCount === recipients.length ? "sent" : sentCount > 0 ? "partial" : "failed";
    const { error: updateError } = await serviceClient.from("promo_email_campaigns").update({
      sent_count: sentCount,
      failed_count: failedCount,
      status,
      completed_at: new Date().toISOString(),
    }).eq("id", campaign.id);
    if (updateError) console.error("Catatan hasil kampanye gagal diperbarui:", updateError.message);

    return jsonResponse({
      campaignId: campaign.id,
      recipientCount: recipients.length,
      sentCount,
      failedCount,
      status,
      ...(failureMessages.length ? { detail: failureMessages.slice(0, 3).join("; ") } : {}),
    });
  } catch (error) {
    // Supabase/PostgREST errors are plain objects, not always Error instances.
    // Preserve their message so admin diagnostics don't collapse into a generic 500.
    console.error("promo-email request failed:", error);
    const message = error instanceof Error
      ? error.message
      : error && typeof error === "object" && "message" in error
        ? String((error as { message: unknown }).message)
        : "Kampanye email belum berhasil diproses.";
    const status = /masuk sebagai admin|sesi admin|akses admin/i.test(message) ? 401 : 500;
    return jsonResponse({ error: message }, status);
  }
});
