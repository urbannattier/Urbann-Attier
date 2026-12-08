const invoiceCard = document.querySelector("#customerInvoiceCard");
const invoiceToken = new URLSearchParams(window.location.search).get("token") || "";
let currentInvoice = null;

function escapeInvoiceHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function invoiceRupiah(value) {
  const amount = Number(value);
  return Number.isSafeInteger(amount)
    ? new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(amount)
    : "—";
}

function invoiceDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat("id-ID", { dateStyle: "long", timeStyle: "short" }).format(date);
}

function getPaymentLabel(order) {
  if (order.payment_status === "paid") return "Lunas";
  if (order.payment_status === "rejected") return "Gagal / kedaluwarsa";
  if (order.payment_status === "refunded") return "Dana dikembalikan";
  if (order.payment_status === "refund_required") return "Refund perlu ditangani";
  if (order.payment_status === "waiting_confirmation") return "Menunggu konfirmasi pembayaran";
  return "Belum dibayar";
}

function getDeliveryLabel(order) {
  if (order.customer_received_at) return `Dikonfirmasi pelanggan pada ${invoiceDate(order.customer_received_at)}`;
  if (order.shipping_status === "delivered" && order.tracking_delivered_at) {
    const receiver = order.tracking_pod_receiver ? ` · diterima oleh ${order.tracking_pod_receiver}` : "";
    return `Kurir menyatakan terkirim${receiver}${order.tracking_delivered_at ? ` · ${invoiceDate(order.tracking_delivered_at)}` : ""}`;
  }
  if (order.shipping_status === "delivered") return "Status pengiriman ditandai terkirim; konfirmasi kurir belum tersedia";
  if (order.status === "shipped") return order.tracking_last_status || "Dalam pengiriman";
  if (order.status === "processing") return "Pesanan sedang disiapkan";
  if (order.status === "cancelled") return "Pesanan dibatalkan";
  return "Menunggu proses pengiriman";
}

function renderInvoice(order, items, notice = "") {
  const paymentClass = order.payment_status === "paid" ? "is-paid" : ["rejected", "refunded", "refund_required"].includes(order.payment_status) ? "is-failed" : "";
  const rows = items.length ? items.map((item) => `<tr>
    <td><strong>${escapeInvoiceHtml(item.product_name)}</strong><br><span class="customer-invoice-muted">${escapeInvoiceHtml(item.color_name)} · ${escapeInvoiceHtml(item.size_name)}</span></td>
    <td>${Number(item.quantity)} pcs</td><td>${invoiceRupiah(item.line_total)}</td>
  </tr>`).join("") : '<tr><td colspan="3">Rincian produk tidak tersedia.</td></tr>';
  const deliveryEvents = [
    order.shipping_provider ? `${order.shipping_provider}${order.shipping_service ? ` · ${order.shipping_service}` : ""}` : "",
    order.tracking_number ? `Resi: ${order.tracking_number}` : "",
    order.tracking_last_status ? `Status kurir: ${order.tracking_last_status}` : "",
    order.tracking_last_event ? `Update terakhir: ${order.tracking_last_event}` : "",
    order.tracking_error ? `Pembaruan resi berikutnya belum tersedia: ${order.tracking_error}` : "",
  ].filter(Boolean);
  const showConfirmation = order.shipping_status === "delivered" && order.tracking_delivered_at && !order.customer_received_at && order.status !== "cancelled";

  invoiceCard.innerHTML = `
    <p class="customer-invoice-eyebrow">Bukti pesanan · Urbann Attier</p>
    <span class="customer-invoice-status ${paymentClass}">${escapeInvoiceHtml(getPaymentLabel(order))}</span>
    <h1>Invoice Pesanan</h1>
    ${notice ? `<p class="customer-invoice-alert" role="status">${escapeInvoiceHtml(notice)}</p>` : ""}
    <div class="customer-invoice-grid">
      <div><span>Nomor pesanan</span><strong>${escapeInvoiceHtml(order.order_number)}</strong></div>
      <div><span>Tanggal dibuat</span><strong>${invoiceDate(order.created_at)}</strong></div>
      <div><span>Status penerimaan</span><strong>${escapeInvoiceHtml(getDeliveryLabel(order))}</strong></div>
      <div><span>Metode pembayaran</span><strong>${escapeInvoiceHtml(order.payment_method === "doku_checkout" ? "DOKU" : order.payment_method || "—")}</strong></div>
    </div>
    <section class="customer-invoice-section"><h2>Informasi penerima</h2>
      <p><strong>${escapeInvoiceHtml(order.customer_name)}</strong><br>${escapeInvoiceHtml(order.customer_phone)}${order.customer_email ? `<br>${escapeInvoiceHtml(order.customer_email)}` : ""}</p>
      <p>${escapeInvoiceHtml(order.address_line)}, ${escapeInvoiceHtml(order.district)}, ${escapeInvoiceHtml(order.city)}, ${escapeInvoiceHtml(order.province)} ${escapeInvoiceHtml(order.postal_code)}</p>
      ${order.customer_note ? `<p class="customer-invoice-muted">Catatan untuk kurir: ${escapeInvoiceHtml(order.customer_note)}</p>` : ""}
    </section>
    <section class="customer-invoice-section"><h2>Rincian produk</h2>
      <div style="overflow-x:auto"><table class="customer-invoice-items"><thead><tr><th>Produk / pilihan</th><th>Jumlah</th><th>Subtotal</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="customer-invoice-total"><span>Subtotal produk</span><strong>${invoiceRupiah(order.subtotal_amount)}</strong></div>
      ${Number(order.discount_amount) ? `<div class="customer-invoice-total"><span>Diskon member</span><strong>− ${invoiceRupiah(order.discount_amount)}</strong></div>` : ""}
      <div class="customer-invoice-total"><span>Pengemasan</span><strong>${invoiceRupiah(order.packaging_fee)}</strong></div>
      <div class="customer-invoice-total"><span>Pengiriman</span><strong>${order.shipping_fee == null ? "Belum ditentukan" : invoiceRupiah(order.shipping_fee)}</strong></div>
      <div class="customer-invoice-total customer-invoice-grand"><span>Total invoice</span><strong>${invoiceRupiah(order.total_amount)}</strong></div>
    </section>
    <section class="customer-invoice-section"><h2>Pelacakan pengiriman</h2>
      ${deliveryEvents.length ? deliveryEvents.map((line) => `<p class="customer-invoice-muted">${escapeInvoiceHtml(line)}</p>`).join("") : '<p class="customer-invoice-muted">Informasi resi akan tampil setelah pesanan dikirim.</p>'}
      ${order.tracking_checked_at ? `<p class="customer-invoice-muted">Dicek ${invoiceDate(order.tracking_checked_at)}</p>` : ""}
    </section>
    ${showConfirmation ? '<div class="customer-invoice-actions"><button class="button button-primary" id="confirmDeliveryButton" type="button">Ya, pesanan sudah saya terima</button></div><p class="customer-invoice-muted">Kurir melaporkan paket terkirim. Konfirmasi ini membantu kami mencatat bahwa paket sudah diterima oleh Anda.</p>' : ""}
    ${order.customer_received_at ? '<p class="customer-invoice-alert">Penerimaan pesanan ini sudah dikonfirmasi. Terima kasih telah berbelanja di Urbann Attier.</p>' : ""}
    ${order.whatsapp_notifications_opt_in ? '<div class="customer-invoice-actions"><button class="button button-quiet" id="unsubscribeWhatsAppButton" type="button">Berhenti menerima pembaruan WhatsApp untuk pesanan ini</button></div>' : ""}
    <p class="customer-invoice-muted" style="margin-top:1.5rem">Jika ada masalah dengan pesanan atau pengiriman, hubungi admin melalui saluran bantuan di situs kami.</p>`;

  document.querySelector("#confirmDeliveryButton")?.addEventListener("click", confirmDelivery);
  document.querySelector("#unsubscribeWhatsAppButton")?.addEventListener("click", unsubscribeWhatsApp);
}

async function getClient() {
  if (window.urbannSupabaseClient) return window.urbannSupabaseClient;
  const config = window.URBANN_SUPABASE_CONFIG;
  if (!config?.url || !config?.publishableKey || !window.supabase?.createClient) throw new Error("Koneksi invoice belum tersedia.");
  window.urbannSupabaseClient = window.supabase.createClient(config.url, config.publishableKey);
  return window.urbannSupabaseClient;
}

async function loadInvoice(notice = "") {
  if (!invoiceToken) throw new Error("Tautan invoice tidak lengkap.");
  const client = await getClient();
  const { data, error } = await client.functions.invoke("customer-order-invoice", { body: { action: "get", invoiceToken } });
  if (error) throw new Error(data?.error || "Invoice belum dapat dimuat.");
  if (data?.error || !data?.order) throw new Error(data?.error || "Invoice tidak ditemukan.");
  currentInvoice = data;
  renderInvoice(data.order, data.items || [], notice);
}

async function confirmDelivery(event) {
  const button = event.currentTarget;
  button.disabled = true;
  button.textContent = "Menyimpan konfirmasi…";
  try {
    const client = await getClient();
    const { data, error } = await client.functions.invoke("customer-order-invoice", { body: { action: "confirm-delivery", invoiceToken } });
    if (error) throw new Error(data?.error || "Konfirmasi belum tersimpan.");
    if (data?.error) throw new Error(data.error);
    await loadInvoice("Penerimaan pesanan berhasil dikonfirmasi.");
  } catch (error) {
    button.disabled = false;
    button.textContent = "Ya, pesanan sudah saya terima";
    const message = invoiceCard.querySelector(".customer-invoice-alert");
    if (message) message.textContent = error.message;
    else invoiceCard.insertAdjacentHTML("afterbegin", `<p class="customer-invoice-alert customer-invoice-error" role="alert">${escapeInvoiceHtml(error.message)}</p>`);
  }
}

async function unsubscribeWhatsApp(event) {
  const button = event.currentTarget;
  button.disabled = true;
  button.textContent = "Menyimpan pilihan…";
  try {
    const client = await getClient();
    const { data, error } = await client.functions.invoke("customer-order-invoice", { body: { action: "unsubscribe-whatsapp", invoiceToken } });
    if (error) throw new Error(data?.error || "Pilihan belum tersimpan.");
    if (data?.error) throw new Error(data.error);
    await loadInvoice("Anda berhenti menerima pembaruan WhatsApp untuk pesanan ini.");
  } catch (error) {
    button.disabled = false;
    button.textContent = "Berhenti menerima pembaruan WhatsApp untuk pesanan ini";
    const message = invoiceCard.querySelector(".customer-invoice-alert");
    if (message) message.textContent = error.message;
  }
}

loadInvoice().catch((error) => {
  invoiceCard.innerHTML = `<p class="customer-invoice-eyebrow">Urbann Attier</p><h1>Invoice belum dapat dimuat</h1><p class="customer-invoice-error" role="alert">${escapeInvoiceHtml(error.message)}</p><a class="button button-primary" href="index.html">Kembali ke toko</a>`;
});
