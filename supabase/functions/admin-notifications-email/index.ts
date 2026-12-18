import { createClient } from "npm:@supabase/supabase-js@2";

// deno-lint-ignore no-explicit-any
type ServiceClient = ReturnType<typeof createClient<any>>;

type QueuedNotification = {
  notification_id: number;
  recipient_id: string;
  recipient_email: string;
  recipient_name: string;
  kind: string;
  title: string;
  message: string;
  href: string;
  created_at: string;
  email_attempts: number;
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character] || character);
}

function adminNotificationUrl(href: string) {
  const view = ({ "#orders": "orders", "#affiliates": "affiliates", "#reviews": "reviews", "#products": "products" } as Record<string, string>)[href] || "notifications";
  return `https://urbannattier.com/admin.html#${view}`;
}

async function finishNotification(serviceClient: ServiceClient, notificationId: number, sent: boolean, errorMessage = "") {
  const { error } = await serviceClient.rpc("service_finish_admin_notification_email", {
    p_notification_id: notificationId,
    p_sent: sent,
    p_error: errorMessage,
  });
  if (error) throw error;
}

Deno.serve(async (request) => {
  if (request.method !== "POST") return jsonResponse({ error: "Metode permintaan tidak didukung." }, 405);

  const expectedSecret = Deno.env.get("ADMIN_NOTIFICATION_DISPATCH_SECRET") || "";
  const suppliedSecret = request.headers.get("x-admin-notification-secret") || "";
  if (!expectedSecret || suppliedSecret !== expectedSecret) return jsonResponse({ error: "Akses dispatcher tidak valid." }, 401);

  const serviceUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const resendKey = Deno.env.get("RESEND_API_KEY");
  const sender = Deno.env.get("PROMO_FROM_EMAIL");
  if (!serviceUrl || !serviceKey) return jsonResponse({ error: "Konfigurasi Supabase server belum lengkap." }, 500);
  if (!resendKey || !sender) return jsonResponse({ error: "Layanan email belum dikonfigurasi." }, 503);

  const serviceClient = createClient(serviceUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await serviceClient.rpc("service_claim_admin_notification_emails", { p_limit: 25 });
  if (error) {
    console.error("Antrean email notifikasi admin gagal dibaca:", error.message);
    return jsonResponse({ error: "Antrean email notifikasi belum dapat diproses." }, 500);
  }

  const rows = (data || []) as QueuedNotification[];
  let sentCount = 0;
  let failedCount = 0;
  for (const notification of rows) {
    try {
      const destination = adminNotificationUrl(notification.href);
      const greeting = notification.recipient_name ? `Halo ${escapeHtml(notification.recipient_name)},` : "Halo Admin,";
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${resendKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": `urbann-admin-notification-${notification.notification_id}`,
        },
        body: JSON.stringify({
          from: sender,
          to: [notification.recipient_email],
          subject: `Urbann Attier | ${notification.title}`,
          html: `<div style="max-width:620px;margin:0 auto;padding:28px 20px;color:#302b2c;background:#fffdfa;font:15px/1.65 Arial,sans-serif"><p style="color:#a78043;font:700 17px Georgia,serif">Urbann Attier</p><p>${greeting}</p><p style="font-size:18px;font-weight:700">${escapeHtml(notification.title)}</p><p>${escapeHtml(notification.message)}</p><p style="margin:26px 0"><a href="${destination}" style="display:inline-block;padding:12px 18px;border-radius:8px;background:#870b2d;color:#fff;font-weight:bold;text-decoration:none">Buka dashboard</a></p><p style="color:#70686a;font-size:12px">Email ini dikirim karena notifikasi penting masuk saat Anda offline. Notifikasi stok tetap hanya muncul di dashboard.</p></div>`,
          text: `${notification.title}\n\n${notification.message}\n\nBuka dashboard: ${destination}\n\nEmail ini dikirim karena notifikasi penting masuk saat Anda offline. Notifikasi stok tetap hanya muncul di dashboard.`,
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(String(result?.message || result?.error || "Penyedia email menolak pengiriman."));
      await finishNotification(serviceClient, notification.notification_id, true);
      sentCount += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 500) : "Pengiriman email gagal.";
      try { await finishNotification(serviceClient, notification.notification_id, false, message); }
      catch (statusError) { console.error("Status pengiriman email gagal diperbarui:", statusError); }
      failedCount += 1;
    }
  }

  return jsonResponse({ ok: true, claimedCount: rows.length, sentCount, failedCount });
});
