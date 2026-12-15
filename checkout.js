const checkoutProducts = document.querySelector("#checkoutProducts");
const checkoutTotals = document.querySelector("#checkoutTotals");
const checkoutContent = document.querySelector("#checkoutContent");
const checkoutEmpty = document.querySelector("#checkoutEmpty");
const recipientForm = document.querySelector("#recipientForm");
const checkoutActionStatus = document.querySelector("#checkoutActionStatus");
const checkoutWhatsAppButton = document.querySelector("#checkoutPaymentButton");
const dokuPaymentResult = document.querySelector("#dokuPaymentResult");
const dokuPaymentStage = document.querySelector("#dokuPaymentStage");
const dokuPaymentIcon = document.querySelector("#dokuPaymentIcon");
const dokuPaymentEyebrow = document.querySelector("#dokuPaymentEyebrow");
const dokuPaymentTitle = document.querySelector("#dokuPaymentTitle");
const dokuPaymentMessage = document.querySelector("#dokuPaymentMessage");
const paymentInvoice = document.querySelector("#paymentInvoice");
const invoiceOrderNumber = document.querySelector("#invoiceOrderNumber");
const invoiceOrderDate = document.querySelector("#invoiceOrderDate");
const invoiceStatusBadge = document.querySelector("#invoiceStatusBadge");
const invoiceRecipient = document.querySelector("#invoiceRecipient");
const invoiceShipping = document.querySelector("#invoiceShipping");
const invoicePaymentMethod = document.querySelector("#invoicePaymentMethod");
const invoiceItems = document.querySelector("#invoiceItems");
const invoiceTotals = document.querySelector("#invoiceTotals");
const invoicePaymentNote = document.querySelector("#invoicePaymentNote");
const destinationSearchInput = document.querySelector("#shippingDestinationSearch");
const destinationSearchButton = document.querySelector("#searchShippingDestination");
const destinationResults = document.querySelector("#shippingDestinationResults");
const destinationSelectedMessage = document.querySelector("#shippingDestinationSelected");
const loadShippingRatesButton = document.querySelector("#loadShippingRates");
const shippingRateStatus = document.querySelector("#shippingRateStatus");
const shippingRateList = document.querySelector("#shippingRateList");
const checkoutProjectRef = window.URBANN_SUPABASE_CONFIG?.url?.match(/^https:\/\/([a-z0-9-]+)\.supabase\.co\/?$/i)?.[1] || "default";
const checkoutTokenStorageKey = `urbann-attier-checkout-token-v1:${checkoutProjectRef}`;
const checkoutFingerprintStorageKey = `urbann-attier-checkout-fingerprint-v1:${checkoutProjectRef}`;
const dokuPaymentStatusTokenStorageKey = `urbann-attier-doku-status-token-v1:${checkoutProjectRef}`;
const checkoutSourceStorageKey = "urbann-attier-checkout-source";
const dokuCheckoutContextStoragePrefix = `urbann-attier-doku-checkout-context-v1:${checkoutProjectRef}:`;
const SHIPPING_WEIGHT_PER_PIECE_GRAMS = 500;
const isDokuPaymentReturn = new URLSearchParams(window.location.search).get("payment_return") === "doku";
const requestedCheckoutSource = new URLSearchParams(window.location.search).get("source");
let checkoutSource = requestedCheckoutSource === "direct" || requestedCheckoutSource === "cart"
  ? requestedCheckoutSource
  : "cart";
if (!isDokuPaymentReturn && requestedCheckoutSource !== "direct" && requestedCheckoutSource !== "cart") {
  try {
    checkoutSource = sessionStorage.getItem(checkoutSourceStorageKey) === "direct" ? "direct" : "cart";
  } catch {
    checkoutSource = "cart";
  }
}
if (!isDokuPaymentReturn) {
  try { sessionStorage.setItem(checkoutSourceStorageKey, checkoutSource); } catch { /* Checkout still works from the explicit URL source. */ }
}

let selectedDestination = null;
let availableShippingRates = [];
let selectedShippingRate = null;
let destinationSearchCache = new Map();
let checkoutSubtotal = 0;
let allPricesAvailable = false;
let checkoutAuthReady = false;
let checkoutMemberSession = null;
let paymentRetryAvailable = false;
let serverPaymentSummary = null;
let beginCheckoutSent = false;
let activeDokuCheckoutContext = null;

function getCheckoutItems() {
  return checkoutSource === "direct"
    ? UrbannCart.getDirectCheckoutItems()
    : UrbannCart.getItems();
}

function saveDokuCheckoutContext(checkoutToken, items) {
  const storageKey = `${dokuCheckoutContextStoragePrefix}${checkoutToken}`;
  const context = JSON.stringify({
    checkoutToken,
    source: checkoutSource,
    items,
  });
  let saved = false;
  try {
    sessionStorage.setItem(storageKey, context);
    saved = true;
  } catch { /* Try persistent storage for the DOKU return. */ }
  try {
    localStorage.setItem(storageKey, context);
    saved = true;
  } catch { /* Session storage remains sufficient for same-tab returns. */ }
  return saved;
}

function readDokuCheckoutContext(checkoutToken) {
  const storageKey = `${dokuCheckoutContextStoragePrefix}${checkoutToken}`;
  for (const getStorage of [() => sessionStorage, () => localStorage]) {
    try {
      const storage = getStorage();
      const context = JSON.parse(storage.getItem(storageKey) || "null");
      if (context?.checkoutToken === checkoutToken && ["cart", "direct"].includes(context.source)) return context;
    } catch {
      // Try the other available storage location.
    }
  }
  return null;
}

function clearDokuCheckoutContext(checkoutToken) {
  if (!checkoutToken) return;
  const storageKey = `${dokuCheckoutContextStoragePrefix}${checkoutToken}`;
  for (const getStorage of [() => sessionStorage, () => localStorage]) {
    try {
      const storage = getStorage();
      const context = JSON.parse(storage.getItem(storageKey) || "null");
      if (context?.checkoutToken === checkoutToken) storage.removeItem(storageKey);
    } catch {
      // Ignore unavailable or malformed browser storage.
    }
  }
}

function escapeCheckoutHtml(value) {
  return window.urbannEscapeHtml(String(value ?? ""));
}

function getItemsWeight(items = getCheckoutItems()) {
  return items.reduce((sum, item) => {
    const product = UrbannCart.findProduct(item.productId);
    const weight = Number(product?.shippingWeightGrams) || SHIPPING_WEIGHT_PER_PIECE_GRAMS;
    return sum + (Number(item.quantity) || 0) * weight;
  }, 0);
}

function getCheckoutPayloadSnapshot() {
  const items = getCheckoutItems();
  const recipient = recipientForm ? new FormData(recipientForm) : new FormData();
  const customer = {
    name: String(recipient.get("name") || "").trim(),
    phone: String(recipient.get("phone") || "").trim(),
    address: String(recipient.get("address") || "").trim(),
    province: String(recipient.get("province") || "").trim(),
    city: String(recipient.get("city") || "").trim(),
    district: String(recipient.get("district") || "").trim(),
    postal_code: String(recipient.get("postalCode") || "").trim(),
    note: String(recipient.get("note") || "").trim(),
    whatsapp_notifications_opt_in: recipient.get("whatsappNotificationsOptIn") === "on",
  };
  const cartSnapshot = items.map((item) => ({
    product_id: Number(item.productId),
    mode: item.mode,
    color: item.color,
    size: item.size,
    quantity: Number(item.quantity),
  }));
  return { customer, items: cartSnapshot };
}

function hasMatchingCheckoutToken() {
  if (!checkoutAuthReady) return false;
  const token = sessionStorage.getItem(checkoutTokenStorageKey);
  const savedFingerprint = sessionStorage.getItem(checkoutFingerprintStorageKey);
  if (!token || !savedFingerprint) return false;
  try {
    const saved = JSON.parse(savedFingerprint);
    const current = getCheckoutPayloadSnapshot();
    return saved.source === checkoutSource
      && JSON.stringify(saved.customer) === JSON.stringify(current.customer)
      && JSON.stringify(saved.items) === JSON.stringify(current.items)
      && saved.memberId === (checkoutMemberSession?.user?.id || null);
  } catch {
    return false;
  }
}

function resetShippingRates(message = "") {
  availableShippingRates = [];
  selectedShippingRate = null;
  serverPaymentSummary = null;
  if (shippingRateList) shippingRateList.innerHTML = "";
  if (shippingRateStatus) shippingRateStatus.textContent = message;
  updateCheckoutSummary();
}

function updateOrderButton() {
  if (!checkoutWhatsAppButton) return;

  const items = getCheckoutItems();
  const stockCheck = UrbannCart.validateItems(items);
  const hasPendingCheckout = hasMatchingCheckoutToken();
  const selectedRateMatchesCart = selectedShippingRate
    && selectedShippingRate.weightGrams === getItemsWeight(items);
  const canSubmit = checkoutAuthReady
    && allPricesAvailable
    && Boolean(selectedDestination)
    && Boolean(selectedRateMatchesCart)
    && (stockCheck.ok || hasPendingCheckout);

  checkoutWhatsAppButton.disabled = !canSubmit;
  if (!checkoutAuthReady) {
    checkoutWhatsAppButton.textContent = "Memeriksa akun…";
  } else if (!allPricesAvailable) {
    checkoutWhatsAppButton.textContent = "Harga produk belum lengkap";
  } else if (!selectedDestination) {
    checkoutWhatsAppButton.textContent = "Pilih wilayah tujuan";
  } else if (!selectedRateMatchesCart) {
    checkoutWhatsAppButton.textContent = "Pilih layanan pengiriman";
  } else if (!stockCheck.ok && !hasPendingCheckout) {
    checkoutWhatsAppButton.textContent = "Periksa stok pesanan";
  } else if (paymentRetryAvailable) {
    checkoutWhatsAppButton.textContent = "Pilih metode pembayaran lain";
  } else {
    checkoutWhatsAppButton.textContent = "Bayar sekarang";
  }

  if (!stockCheck.ok) {
    checkoutActionStatus.textContent = hasPendingCheckout
      ? "Checkout sebelumnya mungkin sudah tercatat. Coba lagi dengan data pesanan, penerima, dan pilihan pengiriman yang sama."
      : stockCheck.message;
  } else if (checkoutActionStatus.textContent === stockCheck.message) {
    checkoutActionStatus.textContent = "";
  }
}

function updateCheckoutSummary() {
  const packagingFee = BIAYA_PENGEMASAN == null ? null : Number(BIAYA_PENGEMASAN);
  const selectedFee = selectedShippingRate ? Number(selectedShippingRate.cost) : null;
  const packagingElement = document.querySelector("#checkoutPackagingFee");
  const shippingElement = document.querySelector("#checkoutShippingFee");
  const grandTotalElement = document.querySelector("#checkoutGrandTotal");
  const campaignDiscountRow = document.querySelector("#checkoutCampaignDiscountRow");
  const discountRow = document.querySelector("#checkoutDiscountRow");
  const discountTokensRow = document.querySelector("#checkoutDiscountTokensRow");
  const memberNote = document.querySelector("#checkoutMemberNote");

  if (serverPaymentSummary) {
    campaignDiscountRow.hidden = !(serverPaymentSummary.campaignDiscountAmount > 0);
    if (serverPaymentSummary.campaignDiscountAmount > 0) {
      document.querySelector("#checkoutCampaignDiscountLabel").textContent = `Diskon kampanye ${serverPaymentSummary.campaignDiscountPercent}%`;
      document.querySelector("#checkoutCampaignDiscountAmount").textContent = `−${UrbannCart.formatRupiah(serverPaymentSummary.campaignDiscountAmount)}`;
    }
    discountRow.hidden = !checkoutMemberSession;
    discountTokensRow.hidden = !checkoutMemberSession;
    if (checkoutMemberSession) {
      document.querySelector("#checkoutDiscountLabel").textContent = serverPaymentSummary.discountAmount > 0
        ? `Diskon member ${serverPaymentSummary.discountPercent}% (pesanan ${serverPaymentSummary.discountOrderNumber}/5)`
        : "Diskon member";
      document.querySelector("#checkoutDiscountAmount").textContent = serverPaymentSummary.discountAmount > 0
        ? `−${UrbannCart.formatRupiah(serverPaymentSummary.discountAmount)}`
        : "Tidak berlaku untuk pesanan ini";
      document.querySelector("#checkoutDiscountTokens").textContent = `${serverPaymentSummary.discountTokensRemaining ?? 0} dari 5 pesanan`;
      memberNote.textContent = "Diskon kampanye dan benefit member telah dihitung ulang oleh server. Promo kampanye diterapkan lebih dahulu; diskon member dihitung dari sisa subtotal produk. Kuota member dihitung setelah pembayaran berhasil; pesanan yang menunggu pembayaran menahan kuota sementara.";
    }
  } else {
    campaignDiscountRow.hidden = true;
    discountRow.hidden = true;
    discountTokensRow.hidden = true;
    if (memberNote) {
      memberNote.innerHTML = checkoutMemberSession
        ? "Benefit member berlaku selama masa aktif dan kuota yang diatur toko. Promo kampanye yang sedang berlaku dapat digabung; potongan final diverifikasi server."
        : 'Benefit member berlaku selama masa aktif dan kuota yang diatur toko. <a href="akun.html?mode=login&amp;return=checkout">Masuk atau daftar</a> untuk mendapatkannya. Promo kampanye yang berlaku dapat digabung.';
    }
  }

  if (packagingElement) {
    packagingElement.textContent = packagingFee == null
      ? "Akan dikonfirmasi admin"
      : UrbannCart.formatRupiah(packagingFee);
  }
  if (shippingElement) {
    setCheckoutValue(shippingElement, selectedFee == null
      ? "Pilih layanan"
      : UrbannCart.formatRupiah(selectedFee));
  }
  if (grandTotalElement) {
    if (serverPaymentSummary) {
      setCheckoutValue(grandTotalElement, UrbannCart.formatRupiah(serverPaymentSummary.amount));
    } else {
      setCheckoutValue(grandTotalElement, !allPricesAvailable
        ? "Harga belum lengkap"
        : packagingFee == null
          ? "Menunggu biaya pengemasan"
          : selectedFee == null
            ? "Pilih layanan pengiriman"
            : UrbannCart.formatRupiah(checkoutSubtotal + packagingFee + selectedFee));
    }
  }

  updateOrderButton();
}

function setCheckoutValue(element, value) {
  if (element.textContent === value) return;
  element.textContent = value;
  element.classList.remove("checkout-value-updated");
  requestAnimationFrame(() => element.classList.add("checkout-value-updated"));
  element.addEventListener("animationend", () => element.classList.remove("checkout-value-updated"), { once: true });
}

function renderCheckout() {
  serverPaymentSummary = null;
  const items = getCheckoutItems();
  const emptyTitle = document.querySelector("#checkoutEmptyTitle");
  const emptyMessage = document.querySelector("#checkoutEmptyMessage");
  const editLink = document.querySelector("#checkoutEditLink");
  UrbannCart.updateBadges();

  if (isDokuPaymentReturn) {
    checkoutContent.hidden = true;
    checkoutEmpty.hidden = true;
    return;
  }

  if (!items.length) {
    checkoutContent.hidden = true;
    checkoutEmpty.hidden = false;
    if (checkoutSource === "direct") {
      if (emptyTitle) emptyTitle.textContent = "Produk checkout langsung tidak ditemukan";
      if (emptyMessage) emptyMessage.textContent = "Pilih produk dan tekan “Checkout sekarang” kembali. Keranjang Anda tetap terpisah.";
    }
    return;
  }

  if (editLink) {
    editLink.hidden = checkoutSource === "direct";
    if (checkoutSource === "direct") {
      editLink.href = `detail-produk.html?id=${encodeURIComponent(items[0].productId)}`;
      editLink.textContent = "Ubah pilihan produk";
      editLink.hidden = false;
    } else {
      editLink.href = "keranjang.html";
      editLink.textContent = "Ubah keranjang";
    }
  }

  checkoutContent.hidden = false;
  checkoutEmpty.hidden = true;
  checkoutSubtotal = 0;
  allPricesAvailable = true;

  checkoutProducts.innerHTML = items.map((item) => {
    const product = UrbannCart.findProduct(item.productId);
    if (!product) {
      allPricesAvailable = false;
      return "";
    }
    const variant = product.varianWarna.find((color) => color.nama === item.color);
    const price = UrbannCart.pricing(product, item);
    const safe = escapeCheckoutHtml;
    const photo = window.urbannSafeImageUrl(variant?.foto || product.varianWarna[0]?.foto || "");
    if (price.subtotal == null) allPricesAvailable = false;
    else checkoutSubtotal += price.subtotal;

    return `
      <article class="checkout-product">
        <img src="${safe(photo)}" alt="${safe(product.nama)}, warna ${safe(item.color)}" />
        <div class="checkout-product-info">
          <h3>${safe(product.nama)}</h3>
          <p>${safe(UrbannCart.description(product, item))}</p>
          <p>${price.label} · ${UrbannCart.formatRupiah(price.unitPrice)} / pcs</p>
        </div>
        <div class="checkout-product-price"><span>${item.quantity} pcs</span><strong>${UrbannCart.formatRupiah(price.subtotal)}</strong></div>
      </article>
    `;
  }).join("");

  checkoutTotals.innerHTML = `
    <p class="checkout-total-row"><span>Jumlah produk</span><strong>${items.reduce((sum, item) => sum + item.quantity, 0)} pcs</strong></p>
    <p class="checkout-total-row"><span>Subtotal produk</span><strong>${allPricesAvailable ? UrbannCart.formatRupiah(checkoutSubtotal) : "Harga belum lengkap"}</strong></p>
  `;

  if (!beginCheckoutSent && allPricesAvailable) {
    const analyticsItems = items
      .map((item) => UrbannCart.analyticsItem(UrbannCart.findProduct(item.productId), item))
      .filter(Boolean);
    if (analyticsItems.length) {
      window.urbannTrack?.("begin_checkout", {
        currency: "IDR",
        value: analyticsItems.reduce((sum, item) => sum + item.price * item.quantity, 0),
        items: analyticsItems,
      });
      beginCheckoutSent = true;
    }
  }

  const currentWeight = getItemsWeight(items);
  document.querySelector("#shippingPackageWeight").textContent =
    `Berat perkiraan: ${currentWeight.toLocaleString("id-ID")} gram (${items.reduce((sum, item) => sum + Number(item.quantity || 0), 0)} pcs × 500 gram).`;

  if (selectedShippingRate && selectedShippingRate.weightGrams !== currentWeight) {
    resetShippingRates("Jumlah barang berubah. Periksa tarif pengiriman kembali.");
  } else {
    updateCheckoutSummary();
  }
}

window.URBANN_PRODUCTS_READY.then(renderCheckout);
window.addEventListener("urbann:catalog-updated", renderCheckout);

async function initializeCheckoutMember() {
  const client = window.urbannSupabaseClient;
  if (!client) {
    checkoutAuthReady = true;
    updateOrderButton();
    return;
  }
  try {
    const { data } = await client.auth.getSession();
    checkoutMemberSession = data?.session || null;
    client.auth.onAuthStateChange((_event, session) => {
      checkoutMemberSession = session || null;
      serverPaymentSummary = null;
      updateCheckoutSummary();
    });
  } catch {
    checkoutActionStatus.textContent = "Status akun belum dapat diperiksa. Anda masih bisa berbelanja sebagai tamu.";
    checkoutMemberSession = null;
  } finally {
    checkoutAuthReady = true;
    updateOrderButton();
  }
}
initializeCheckoutMember();

function getCheckoutToken(fingerprint) {
  let token = sessionStorage.getItem(checkoutTokenStorageKey);
  const savedFingerprint = sessionStorage.getItem(checkoutFingerprintStorageKey);
  if (!token || savedFingerprint !== fingerprint) {
    token = globalThis.crypto?.randomUUID?.()
      || "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
        const random = Math.random() * 16 | 0;
        return (char === "x" ? random : (random & 0x3 | 0x8)).toString(16);
      });
    sessionStorage.setItem(checkoutTokenStorageKey, token);
    sessionStorage.setItem(checkoutFingerprintStorageKey, fingerprint);
  }
  return { key: checkoutTokenStorageKey, token };
}

async function getVerifiedCheckoutSession(client) {
  const { data, error } = await client.auth.getSession();
  if (error) throw new Error("Status akun belum dapat diperiksa. Muat ulang halaman lalu coba lagi.");
  let session = data?.session || null;
  if (!session) return null;

  const { error: userError } = await client.auth.getUser(session.access_token);
  if (!userError) return session;

  const { data: refreshed, error: refreshError } = await client.auth.refreshSession();
  if (refreshError || !refreshed?.session) {
    throw new Error("Sesi akun sudah kedaluwarsa. Masuk kembali, lalu coba bayar lagi.");
  }
  session = refreshed.session;
  const { error: refreshedUserError } = await client.auth.getUser(session.access_token);
  if (refreshedUserError) throw new Error("Sesi akun belum valid. Keluar, masuk kembali, lalu coba bayar lagi.");
  return session;
}

async function callShippingFunction(payload) {
  const client = window.urbannSupabaseClient;
  if (!client) throw new Error("Koneksi Supabase belum siap. Muat ulang halaman lalu coba lagi.");

  const { data, error } = await client.functions.invoke("shipping-rates", { body: payload });
  if (error) {
    const responseMessage = data?.error || error.message;
    throw new Error(responseMessage || "Layanan cek ongkir belum dapat dihubungi.");
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

function setSelectedDestination(location) {
  selectedDestination = location;
  destinationSelectedMessage.textContent = location.label;
  destinationSearchInput.value = location.label;
  destinationResults.hidden = true;

  recipientForm.elements.namedItem("province").value = location.province;
  recipientForm.elements.namedItem("city").value = location.city;
  recipientForm.elements.namedItem("district").value = location.district;
  recipientForm.elements.namedItem("postalCode").value = location.postalCode;
  loadShippingRatesButton.disabled = false;
  resetShippingRates("Wilayah dipilih. Klik “Cek ongkir” untuk melihat layanan yang tersedia.");
}

destinationSearchButton?.addEventListener("click", async () => {
  const query = destinationSearchInput.value.trim();
  if (query.length < 3) {
    destinationResults.hidden = true;
    shippingRateStatus.textContent = "Masukkan nama wilayah atau kode pos minimal 3 karakter.";
    return;
  }

  destinationSearchButton.disabled = true;
  destinationSearchButton.textContent = "Mencari…";
  shippingRateStatus.textContent = "Mencari wilayah tujuan…";
  destinationResults.hidden = true;

  try {
    const cacheKey = query.toLocaleLowerCase("id-ID");
    let result = destinationSearchCache.get(cacheKey);
    if (!result) {
      result = await callShippingFunction({ action: "search-destination", query });
      destinationSearchCache.set(cacheKey, result);
    }

    const locations = Array.isArray(result.locations) ? result.locations : [];
    if (!locations.length) {
      shippingRateStatus.textContent = "Wilayah tidak ditemukan. Coba nama kecamatan, kelurahan, atau kode pos.";
      return;
    }

    destinationResults.innerHTML = locations.map((location, index) => `
      <button class="checkout-location-option" type="button" role="option" aria-selected="false" data-location-index="${index}">
        <strong>${escapeCheckoutHtml(location.label || location.subdistrict)}</strong>
        <span>${escapeCheckoutHtml([location.district, location.city, location.province, location.postalCode].filter(Boolean).join(", "))}</span>
      </button>
    `).join("");
    destinationResults.hidden = false;
    shippingRateStatus.textContent = "Pilih lokasi yang sesuai dengan alamat penerima.";
    destinationResults.dataset.locations = JSON.stringify(locations);
  } catch (error) {
    shippingRateStatus.textContent = `Pencarian wilayah gagal: ${error.message}`;
  } finally {
    destinationSearchButton.disabled = false;
    destinationSearchButton.textContent = "Cari wilayah";
  }
});

destinationResults?.addEventListener("click", (event) => {
  const option = event.target.closest("[data-location-index]");
  if (!option) return;
  const locations = JSON.parse(destinationResults.dataset.locations || "[]");
  const location = locations[Number(option.dataset.locationIndex)];
  if (location) setSelectedDestination(location);
});

destinationSearchInput?.addEventListener("input", () => {
  if (selectedDestination && destinationSearchInput.value.trim() !== selectedDestination.label) {
    selectedDestination = null;
    destinationSelectedMessage.textContent = "";
    destinationResults.hidden = true;
    recipientForm.elements.namedItem("province").value = "";
    recipientForm.elements.namedItem("city").value = "";
    recipientForm.elements.namedItem("district").value = "";
    recipientForm.elements.namedItem("postalCode").value = "";
    loadShippingRatesButton.disabled = true;
    resetShippingRates("Pilih kembali wilayah tujuan untuk menghitung ongkir.");
  }
});

destinationSearchInput?.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    destinationSearchButton.click();
  }
});

loadShippingRatesButton?.addEventListener("click", async () => {
  if (!selectedDestination) {
    shippingRateStatus.textContent = "Cari dan pilih wilayah tujuan terlebih dahulu.";
    return;
  }

  const weightGrams = getItemsWeight();
  loadShippingRatesButton.disabled = true;
  loadShippingRatesButton.textContent = "Menghitung tarif…";
  resetShippingRates("Meminta tarif dari RajaOngkir…");

  try {
    const result = await callShippingFunction({
      action: "rates",
      destinationId: selectedDestination.id,
      weightGrams,
    });
    availableShippingRates = Array.isArray(result.rates) ? result.rates : [];
    if (!availableShippingRates.length) {
      shippingRateStatus.textContent = "Belum ada layanan kurir untuk rute ini. Coba wilayah tujuan lain atau hubungi admin.";
      return;
    }

    shippingRateList.innerHTML = availableShippingRates.map((rate, index) => `
      <label class="checkout-rate-option">
        <input type="radio" name="shippingRate" value="${index}" />
        <span class="checkout-rate-details">
          <strong>${escapeCheckoutHtml(rate.courier)} ${escapeCheckoutHtml(rate.service)}</strong>
          <small>${escapeCheckoutHtml(rate.description)}${rate.estimate ? ` · Estimasi ${escapeCheckoutHtml(rate.estimate)}` : ""}</small>
        </span>
        <strong class="checkout-rate-cost">${UrbannCart.formatRupiah(rate.cost)}</strong>
      </label>
    `).join("");
    shippingRateStatus.textContent = `Tarif ditemukan untuk berat ${weightGrams.toLocaleString("id-ID")} gram. Pilih salah satu layanan.`;
  } catch (error) {
    shippingRateStatus.textContent = `Tarif belum dapat dimuat: ${error.message}`;
  } finally {
    loadShippingRatesButton.disabled = !selectedDestination;
    loadShippingRatesButton.textContent = "Cek ongkir lagi";
  }
});

shippingRateList?.addEventListener("change", (event) => {
  if (event.target.name !== "shippingRate") return;
  const rate = availableShippingRates[Number(event.target.value)];
  if (!rate || !Number.isFinite(Number(rate.cost))) return;

  selectedShippingRate = {
    ...rate,
    cost: Number(rate.cost),
    weightGrams: getItemsWeight(),
  };
  serverPaymentSummary = null;
  updateCheckoutSummary();
});

async function getFunctionErrorMessage(error, fallback = "Pembayaran belum dapat disiapkan.") {
  const response = error?.context;
  if (response && typeof response.clone === "function") {
    try {
      const payload = await response.clone().json();
      if (typeof payload?.error === "string" && payload.error.trim()) return payload.error;
      if (typeof payload?.message === "string" && payload.message.trim()) return payload.message;
    } catch {
      // Use the SDK message when the response is not JSON.
    }
  }
  return error?.message || fallback;
}

recipientForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  checkoutActionStatus.textContent = "";

  if (!selectedDestination || !selectedShippingRate) {
    checkoutActionStatus.textContent = "Pilih wilayah tujuan dan layanan pengiriman sebelum melanjutkan.";
    return;
  }

  const items = getCheckoutItems();
  const stockCheck = UrbannCart.validateItems(items);
  if (!items.length) {
    checkoutActionStatus.textContent = checkoutSource === "direct"
      ? "Produk checkout langsung tidak ditemukan. Pilih produk kembali dari halaman produk."
      : "Keranjang kosong. Tambahkan produk terlebih dahulu atau pilih checkout langsung dari halaman produk.";
    return;
  }
  if (selectedShippingRate.weightGrams !== getItemsWeight(items)) {
    resetShippingRates("Jumlah barang berubah. Periksa tarif pengiriman kembali.");
    checkoutActionStatus.textContent = "Berat paket berubah. Silakan hitung ulang ongkir.";
    return;
  }

  const { customer, items: cartSnapshot } = getCheckoutPayloadSnapshot();
  if (!customer.province || !customer.city || !customer.district || !customer.postal_code) {
    checkoutActionStatus.textContent = "Pilih wilayah tujuan dari hasil pencarian RajaOngkir terlebih dahulu.";
    return;
  }
  const client = window.urbannSupabaseClient;
  if (!client) {
    checkoutActionStatus.textContent = "Koneksi Supabase belum siap. Muat ulang halaman lalu coba lagi.";
    return;
  }
  try {
    checkoutMemberSession = await getVerifiedCheckoutSession(client);
  } catch (error) {
    checkoutActionStatus.textContent = error.message;
    return;
  }
  const affiliateAttributionToken = await window.urbannGetAffiliateAttributionToken?.() || null;
  const fingerprint = JSON.stringify({
    source: checkoutSource,
    customer,
    items: cartSnapshot,
    memberId: checkoutMemberSession?.user?.id || null,
    affiliateAttributionToken,
  });
  const hasPendingCheckout = sessionStorage.getItem(checkoutTokenStorageKey)
    && sessionStorage.getItem(checkoutFingerprintStorageKey) === fingerprint;
  if (!stockCheck.ok && !hasPendingCheckout) {
    checkoutActionStatus.textContent = stockCheck.message;
    return;
  }
  const { token } = getCheckoutToken(fingerprint);

  checkoutWhatsAppButton.disabled = true;
  paymentRetryAvailable = false;
  checkoutWhatsAppButton.textContent = "Menyiapkan pembayaran…";
  checkoutActionStatus.textContent = "Memeriksa stok, harga, dan tarif pengiriman di server.";

  try {
    if (!saveDokuCheckoutContext(token, items)) {
      throw new Error("Sesi pembayaran tidak dapat disimpan. Aktifkan penyimpanan situs lalu coba lagi.");
    }

    const analyticsCapture = (async () => {
      try {
        const analyticsContext = await window.urbannGetAnalyticsContext?.();
        if (analyticsContext?.clientId && analyticsContext?.sessionId) {
          const { error: analyticsError } = await client.functions.invoke("capture-ga4-checkout", {
            body: { checkoutToken: token, ...analyticsContext },
          });
          if (analyticsError) console.warn("GA4 checkout context could not be saved.", analyticsError.message);
        }
      } catch (analyticsError) {
        console.warn("GA4 checkout context could not be saved.", analyticsError);
      }
    })();

    const { data, error } = await client.functions.invoke("create-doku-payment", {
      body: {
        checkoutToken: token,
        memberAccessToken: checkoutMemberSession?.access_token || null,
        affiliateAttributionToken,
        customer,
        items: cartSnapshot,
        shipping: {
          destinationId: selectedDestination.id,
          weightGrams: selectedShippingRate.weightGrams,
          code: selectedShippingRate.code,
          service: selectedShippingRate.service,
        },
      },
    });
    await analyticsCapture;
    if (error?.context?.status === 404) {
      throw new Error("Layanan pembayaran DOKU belum aktif pada project Supabase yang dipakai. Silakan hubungi admin toko.");
    }
    if (error) throw new Error(data?.error || await getFunctionErrorMessage(error));
    if (data?.error || !data?.paymentUrl || !data?.orderNumber) {
      throw new Error(data?.error || "Respons pembayaran tidak lengkap.");
    }
    try {
      localStorage.setItem(dokuPaymentStatusTokenStorageKey, token);
    } catch {
      // Keep the same-tab session fallback when persistent storage is unavailable.
    }
    sessionStorage.setItem(dokuPaymentStatusTokenStorageKey, token);

    serverPaymentSummary = {
      amount: Number(data.amount),
      campaignDiscountAmount: Number(data.campaignDiscountAmount || 0),
      campaignDiscountPercent: Number(data.campaignDiscountPercent || 0),
      discountAmount: Number(data.discountAmount || 0),
      discountPercent: Number(data.discountPercent || 0),
      discountOrderNumber: data.discountOrderNumber,
      discountTokensRemaining: data.discountTokensRemaining,
    };
    updateCheckoutSummary();

    checkoutActionStatus.textContent = `Pesanan ${data.orderNumber} dibuat dengan total ${data.formattedAmount}. Mengalihkan ke halaman pembayaran DOKU.`;
    window.location.assign(data.paymentUrl);
  } catch (error) {
    checkoutActionStatus.textContent = `Pembayaran belum dapat dibuka: ${error.message || "Terjadi kesalahan."}`;
  } finally {
    updateOrderButton();
  }
});

recipientForm?.addEventListener("input", () => {
  serverPaymentSummary = null;
  updateCheckoutSummary();
});

async function requestDokuPaymentStatus() {
  const checkoutToken = (() => {
    try {
      return localStorage.getItem(dokuPaymentStatusTokenStorageKey)
        || sessionStorage.getItem(dokuPaymentStatusTokenStorageKey)
        || sessionStorage.getItem(checkoutTokenStorageKey)
        || "";
    } catch {
      return sessionStorage.getItem(dokuPaymentStatusTokenStorageKey)
        || sessionStorage.getItem(checkoutTokenStorageKey)
        || "";
    }
  })();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(checkoutToken)) {
    throw new Error("Sesi pembayaran ini tidak ditemukan di browser. Jika Anda sudah membayar, hubungi admin dan sertakan nomor pesanan.");
  }
  activeDokuCheckoutContext = readDokuCheckoutContext(checkoutToken);

  const client = window.urbannSupabaseClient;
  if (!client) throw new Error("Koneksi status pembayaran belum tersedia. Periksa kembali beberapa saat lagi.");
  const { data, error } = await client.functions.invoke("get-doku-payment-status", {
    body: { checkoutToken },
  });
  if (error) throw new Error(data?.error || await getFunctionErrorMessage(error));
  if (data?.error || !data?.orderNumber || !data?.paymentStatus) {
    throw new Error(data?.error || "Status pesanan belum dapat dibaca.");
  }
  return data;
}

function formatInvoiceDate(value) {
  if (!value) return "Belum tersedia";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Belum tersedia";
  return new Intl.DateTimeFormat("id-ID", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "Asia/Jakarta",
  }).format(date);
}

function appendInvoiceTotal(label, amount, { emphasis = false, discount = false } = {}) {
  if (amount == null) return;
  const row = document.createElement("div");
  row.className = `payment-invoice-total${emphasis ? " is-emphasis" : ""}`;
  const name = document.createElement("dt");
  const value = document.createElement("dd");
  name.textContent = label;
  value.textContent = `${discount && Number(amount) > 0 ? "−" : ""}${UrbannCart.formatRupiah(amount)}`;
  row.append(name, value);
  invoiceTotals.append(row);
}

function renderPaymentInvoice(data) {
  const invoice = data.invoice || {};
  const customer = invoice.customer || {};
  const shipping = invoice.shipping || {};
  const totals = invoice.totals || {};
  const status = String(data.paymentStatus || "");

  invoiceOrderNumber.textContent = `Nomor pesanan: ${String(data.orderNumber || "—")}`;
  invoiceOrderDate.textContent = `Dibuat: ${formatInvoiceDate(invoice.createdAt)}`;
  invoiceStatusBadge.dataset.status = status;
  if (status === "paid") {
    invoiceStatusBadge.textContent = data.orderStatus === "cancelled" ? "Lunas · perlu ditinjau" : "Lunas";
  } else if (status === "refunded") {
    invoiceStatusBadge.textContent = "Dana dikembalikan";
  } else if (status === "refund_required") {
    invoiceStatusBadge.textContent = "Perlu penanganan admin";
  } else if (status === "rejected" || status === "expired") {
    invoiceStatusBadge.textContent = "Tidak berhasil";
  } else if (status === "waiting_confirmation" || status === "unpaid") {
    invoiceStatusBadge.textContent = "Tertunda · menunggu konfirmasi";
  } else {
    invoiceStatusBadge.textContent = "Menunggu konfirmasi";
  }

  const recipientLines = [customer.name, customer.phone, customer.address,
    [customer.district, customer.city, customer.province, customer.postalCode].filter(Boolean).join(", "),
    customer.note ? `Catatan kurir: ${customer.note}` : ""];
  invoiceRecipient.replaceChildren();
  recipientLines.filter(Boolean).forEach((line) => {
    const part = document.createElement("span");
    part.textContent = String(line);
    invoiceRecipient.append(part);
  });

  invoiceShipping.textContent = [shipping.provider, shipping.service].filter(Boolean).join(" · ") || "Informasi layanan pengiriman belum tersedia.";
  const paymentMethod = String(invoice.paymentMethod || "DOKU");
  invoicePaymentMethod.textContent = paymentMethod === "doku_checkout"
    ? "DOKU"
    : paymentMethod.replaceAll("_", " ");
  invoiceItems.replaceChildren();
  const items = Array.isArray(invoice.items) ? invoice.items : [];
  if (!items.length) {
    const emptyMessage = document.createElement("p");
    emptyMessage.className = "payment-invoice-empty";
    emptyMessage.textContent = "Rincian produk belum tersedia. Hubungi admin dengan menyertakan nomor pesanan.";
    invoiceItems.append(emptyMessage);
  }
  const tierLabels = { ecer: "Ecer", serian: "Serian", grosir: "Grosir" };
  items.forEach((item) => {
    const row = document.createElement("article");
    row.className = "payment-invoice-item";
    const details = document.createElement("div");
    const title = document.createElement("strong");
    const variant = document.createElement("span");
    const pricing = document.createElement("span");
    const quantity = document.createElement("span");
    const lineTotal = document.createElement("strong");
    title.textContent = String(item.productName || "Produk Urbann Attier");
    variant.textContent = [item.colorName, item.sizeName].filter(Boolean).join(" · ");
    pricing.textContent = `${tierLabels[item.pricingTier] || "Harga"} · ${UrbannCart.formatRupiah(item.unitPrice)} / pcs`;
    quantity.textContent = `${Number(item.quantity) || 0} pcs`;
    lineTotal.textContent = UrbannCart.formatRupiah(item.lineTotal);
    details.append(title, variant, pricing);
    row.append(details, quantity, lineTotal);
    invoiceItems.append(row);
  });

  invoiceTotals.replaceChildren();
  appendInvoiceTotal("Subtotal produk", totals.subtotal);
  if (Number(totals.campaignDiscount) > 0) appendInvoiceTotal("Diskon kampanye", totals.campaignDiscount, { discount: true });
  if (Number(totals.discount) > 0) appendInvoiceTotal("Diskon member", totals.discount, { discount: true });
  appendInvoiceTotal("Biaya pengemasan", totals.packaging);
  appendInvoiceTotal("Ongkos kirim", totals.shipping);
  appendInvoiceTotal("Total pembayaran", totals.total ?? data.amount, { emphasis: true });

  invoicePaymentNote.textContent = data.paymentReconciliationRequired
    ? "Pembayaran diterima. Pesanan sedang ditinjau admin; hubungi admin sebelum membuat pesanan baru."
    : status === "paid"
      ? invoice.paidAt
        ? `Dibayar melalui DOKU pada ${formatInvoiceDate(invoice.paidAt)}.`
        : "Pembayaran tercatat melalui DOKU."
      : status === "refunded"
        ? "Catatan pesanan menunjukkan dana telah dikembalikan. Hubungi admin jika Anda masih memiliki pertanyaan."
        : status === "refund_required"
          ? "Pembayaran diterima, tetapi pesanan memerlukan penanganan admin. Admin akan menghubungi Anda mengenai pengembalian dana."
        : status === "rejected" || status === "expired"
          ? "Jika saldo Anda sudah terpotong, jangan membayar ulang; hubungi admin dengan nomor pesanan ini."
          : "Jika Anda sudah membayar, jangan membayar ulang. Status akan berubah setelah notifikasi pembayaran diterima.";
}

function setPaymentStatusStage({ status, eyebrow, title, message, icon }) {
  dokuPaymentStage.dataset.status = status;
  dokuPaymentEyebrow.textContent = eyebrow;
  dokuPaymentTitle.textContent = title;
  dokuPaymentMessage.textContent = message;
  dokuPaymentIcon.textContent = icon;
  dokuPaymentStage.classList.remove("is-animating");
  void dokuPaymentStage.offsetWidth;
  dokuPaymentStage.classList.add("is-animating");
}

function waitForStatusAnimation() {
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  return new Promise((resolve) => window.setTimeout(resolve, reducedMotion ? 0 : 950));
}

async function showDokuPaymentStatus(data) {
  const paymentStatus = String(data.paymentStatus || "");
  const orderStatus = String(data.orderStatus || "");
  const needsReview = paymentStatus === "paid" && orderStatus === "cancelled";
  const isPending = !["paid", "rejected", "expired", "refunded", "refund_required"].includes(paymentStatus);
  let state;

  if (needsReview) {
    state = {
      status: "review",
      eyebrow: "PEMBAYARAN DITERIMA",
      title: "Pesanan sedang ditinjau",
      message: data.paymentReconciliationRequired
        ? "Pembayaran berhasil, tetapi stok perlu ditinjau admin. Hubungi admin sebelum membuat pesanan baru."
        : "Pembayaran berhasil, tetapi pesanan perlu diperiksa admin.",
      icon: "✓",
    };
  } else if (paymentStatus === "paid") {
    state = {
      status: "success",
      eyebrow: "PEMBAYARAN BERHASIL",
      title: "Pembayaran berhasil",
      message: "DOKU telah mengonfirmasi pembayaran. Invoice pesanan Anda siap.",
      icon: "✓",
    };
  } else if (paymentStatus === "refunded") {
    state = {
      status: "refunded",
      eyebrow: "PENGEMBALIAN DANA",
      title: "Dana telah dikembalikan",
      message: "Status pengembalian dana tercatat pada invoice pesanan Anda.",
      icon: "↶",
    };
  } else if (paymentStatus === "rejected" || paymentStatus === "expired" || paymentStatus === "refunded") {
    state = {
      status: "failure",
      eyebrow: "PEMBAYARAN BELUM BERHASIL",
      title: paymentStatus === "expired" ? "Pembayaran kedaluwarsa" : "Pembayaran belum berhasil",
      message: "Periksa invoice dan hubungi admin jika saldo Anda sudah terpotong.",
      icon: "×",
    };
  } else if (paymentStatus === "refund_required") {
    state = {
      status: "review",
      eyebrow: "PEMBAYARAN DITERIMA",
      title: "Pengembalian dana sedang ditangani",
      message: "Pembayaran berhasil, tetapi stok perlu ditinjau admin sebelum pesanan dapat dipenuhi.",
      icon: "✓",
    };
  } else {
    state = {
      status: "pending",
      eyebrow: "MENUNGGU KONFIRMASI",
      title: "Pembayaran masih diproses",
      message: "Kami belum menerima konfirmasi final dari DOKU. Invoice tetap tersedia di bawah.",
      icon: "…",
    };
  }

  renderPaymentInvoice(data);
  setPaymentStatusStage(state);
  paymentInvoice.hidden = true;
  await waitForStatusAnimation();
  dokuPaymentStage.hidden = true;
  paymentInvoice.hidden = false;
  paymentInvoice.classList.remove("is-revealing");
  void paymentInvoice.offsetWidth;
  paymentInvoice.classList.add("is-revealing");

  if (paymentStatus === "paid") {
    try { localStorage.removeItem(dokuPaymentStatusTokenStorageKey); } catch { /* storage may be unavailable */ }
    sessionStorage.removeItem(dokuPaymentStatusTokenStorageKey);
    sessionStorage.removeItem(checkoutTokenStorageKey);
    sessionStorage.removeItem(checkoutFingerprintStorageKey);
    if (activeDokuCheckoutContext?.source === "direct") {
      UrbannCart.clearDirectCheckoutItems(activeDokuCheckoutContext.items);
      try { sessionStorage.setItem(checkoutSourceStorageKey, "cart"); } catch { /* Final invoice remains available. */ }
    } else if (activeDokuCheckoutContext?.source === "cart") {
      UrbannCart.clear();
    }
    clearDokuCheckoutContext(activeDokuCheckoutContext?.checkoutToken);
  } else if (paymentStatus === "rejected" || paymentStatus === "expired" || paymentStatus === "refunded") {
    try { localStorage.removeItem(dokuPaymentStatusTokenStorageKey); } catch { /* storage may be unavailable */ }
    sessionStorage.removeItem(dokuPaymentStatusTokenStorageKey);
    sessionStorage.removeItem(checkoutTokenStorageKey);
    sessionStorage.removeItem(checkoutFingerprintStorageKey);
    clearDokuCheckoutContext(activeDokuCheckoutContext?.checkoutToken);
  } else if (paymentStatus === "refund_required") {
    try { localStorage.removeItem(dokuPaymentStatusTokenStorageKey); } catch { /* storage may be unavailable */ }
    sessionStorage.removeItem(dokuPaymentStatusTokenStorageKey);
    sessionStorage.removeItem(checkoutTokenStorageKey);
    sessionStorage.removeItem(checkoutFingerprintStorageKey);
    clearDokuCheckoutContext(activeDokuCheckoutContext?.checkoutToken);
  }
  return !isPending;
}

async function checkDokuPaymentStatus() {
  if (!isDokuPaymentReturn) return;
  dokuPaymentResult.hidden = false;
  dokuPaymentStage.hidden = false;
  paymentInvoice.hidden = true;
  setPaymentStatusStage({
    status: "checking",
    eyebrow: "PEMBAYARAN",
    title: "Menyiapkan invoice",
    message: "Kami sedang mengambil status pembayaran dan rincian pesanan Anda.",
    icon: "…",
  });

  const retryDelays = [3000, 5000, 10000, 15000, 30000];
  let attempt = 0;
  let invoiceShown = false;
  let lastPaymentStatus = "";
  while (true) {
    try {
      const data = await requestDokuPaymentStatus();
      const paymentStatus = String(data.paymentStatus || "");
      if (!invoiceShown || paymentStatus !== lastPaymentStatus) {
        await showDokuPaymentStatus(data);
        invoiceShown = true;
      } else {
        renderPaymentInvoice(data);
      }
      lastPaymentStatus = paymentStatus;
      if (["paid", "rejected", "expired", "refunded", "refund_required"].includes(paymentStatus)) return;
    } catch (error) {
      if (!invoiceShown) {
        setPaymentStatusStage({
          status: "checking",
          eyebrow: "PEMBAYARAN",
          title: "Menyiapkan invoice",
          message: "Konfirmasi sedang dimuat. Halaman akan memperbarui status secara otomatis.",
          icon: "…",
        });
      } else {
        invoicePaymentNote.textContent = "Status pembayaran sedang dicoba perbarui otomatis. Invoice tetap tersimpan di halaman ini.";
      }
    }
    const delay = retryDelays[Math.min(attempt, retryDelays.length - 1)];
    await new Promise((resolve) => window.setTimeout(resolve, delay));
    attempt += 1;
  }
}

if (isDokuPaymentReturn) {
  dokuPaymentResult.hidden = false;
  checkoutContent.hidden = true;
  checkoutEmpty.hidden = true;
  checkDokuPaymentStatus();
}
