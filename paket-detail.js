let produkAktif = null;
const detailContainer = document.getElementById("detailProduk");

let warnaAktif = null;
let ukuranAktif = "";
let fotoAktifIndex = 0;
let pelacakanTambahKeranjangTerakhir = Promise.resolve(false);
const trackedProductViews = new Set();
const detailEscapeHtml = window.urbannEscapeHtml || ((value) => String(value ?? ""));
const detailSafeImageUrl = window.urbannSafeImageUrl || ((value) => value || "");
let productReviewSummary = null;
let productReviewRequest = 0;

function formatReviewDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : new Intl.DateTimeFormat("id-ID", { dateStyle: "medium" }).format(date);
}

function renderProductReviews(summary) {
  const section = detailContainer.querySelector("#productReviews");
  if (!section) return;
  const reviews = Array.isArray(summary?.reviews) ? summary.reviews : [];
  const count = Number(summary?.review_count || 0);
  const average = Number(summary?.average_rating || 0);
  const breakdown = summary?.rating_breakdown || {};
  const userReview = summary?.user_review || null;
  const ratingRows = [5, 4, 3, 2, 1].map((stars) => {
    const amount = Number(breakdown[String(stars)] || 0);
    const percent = count ? Math.round(amount / count * 100) : 0;
    return `<div class="review-rating-row"><span>${stars} <span aria-hidden="true">★</span></span><span class="review-rating-track"><span style="width:${percent}%"></span></span><span>${amount}</span></div>`;
  }).join("");
  const reviewCards = reviews.map((review) => `<article class="product-review-card">
    <div class="product-review-card-heading"><div><strong>${detailEscapeHtml(review.reviewer_display_name)}</strong><span>${detailEscapeHtml(formatReviewDate(review.created_at))}</span></div><span class="review-verified-badge">✓ Pembelian terverifikasi</span></div>
    <p class="product-review-stars" aria-label="Rating ${Number(review.rating)} dari 5">${"★".repeat(Number(review.rating))}${"☆".repeat(5 - Number(review.rating))}</p>
    <p class="product-review-copy">${detailEscapeHtml(review.review_text)}</p>
    <p class="product-review-variant">Varian: ${detailEscapeHtml(review.color_name || "—")} · Ukuran ${detailEscapeHtml(review.size_name || "—")}</p>
  </article>`).join("");

  let actionMarkup = "";
  if (userReview?.status === "pending") {
    actionMarkup = '<p class="review-action-note" role="status">Ulasan Anda sudah diterima dan sedang menunggu persetujuan admin.</p>';
  } else if (userReview?.status === "approved") {
    actionMarkup = '<p class="review-action-note" role="status">Ulasan Anda sudah tampil di halaman produk. Terima kasih telah berbagi pengalaman.</p>';
  } else if (summary?.can_review) {
    actionMarkup = `<button class="review-write-button" id="openProductReviewForm" type="button">✎ ${userReview?.status === "rejected" ? "Perbarui ulasan" : "Tulis ulasan"}</button>
      <p class="review-action-note">Hanya pembeli yang pesanannya sudah diterima dapat menulis ulasan.</p>
      <form class="product-review-form" id="productReviewForm" hidden>
        <p class="review-form-title">${userReview?.status === "rejected" ? "Perbarui ulasan Anda" : "Bagikan pengalaman Anda"}</p>
        <label>Rating Anda</label><div class="review-star-picker" role="group" aria-label="Pilih rating dari 1 sampai 5 bintang">
          ${[1, 2, 3, 4, 5].map((rating) => `<button type="button" data-review-rating="${rating}" class="${userReview?.status === "rejected" && rating <= Number(userReview.rating) ? "is-selected" : ""}" aria-label="${rating} bintang" aria-pressed="${userReview?.status === "rejected" && rating === Number(userReview.rating)}">${userReview?.status === "rejected" && rating <= Number(userReview.rating) ? "★" : "☆"}</button>`).join("")}
        </div>
        <input type="hidden" id="productReviewRating" value="${userReview?.status === "rejected" ? Number(userReview.rating) : ""}">
        <label for="productReviewComment">Ulasan</label><textarea id="productReviewComment" minlength="10" maxlength="2000" required placeholder="Ceritakan pengalaman Anda memakai produk ini.">${detailEscapeHtml(userReview?.status === "rejected" ? userReview.review_text : "")}</textarea>
        <p class="review-form-hint">10–2.000 karakter. Ulasan akan tampil setelah disetujui admin.</p>
        <p class="review-submit-status" id="productReviewSubmitStatus" role="status" aria-live="polite"></p>
        <button class="review-submit-button" type="submit">Kirim ulasan</button>
      </form>`;
  } else if (summary?.is_authenticated) {
    actionMarkup = '<p class="review-action-note">Ulasan hanya dapat ditulis oleh pelanggan yang sudah menerima produk ini. Terima kasih sudah berkunjung.</p>';
  } else {
    actionMarkup = `<a class="review-write-button" href="akun.html?mode=login">Masuk untuk menulis ulasan</a><p class="review-action-note">Ulasan hanya dapat dikirim oleh pelanggan yang masuk dan sudah menerima produk ini.</p>`;
  }

  section.innerHTML = `<div class="product-reviews-heading"><div><p class="review-eyebrow">PENGALAMAN PELANGGAN</p><h2 id="productReviewsTitle">Ulasan pembeli</h2><p class="product-reviews-subtitle">Ulasan berasal dari pelanggan yang telah menerima produk.</p></div></div>
    <div class="product-reviews-summary"><div class="review-average"><strong>${count ? average.toLocaleString("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : "—"}</strong><span>/ 5</span><p class="product-review-stars" aria-label="Rating rata-rata ${count ? average : "belum tersedia"} dari 5">${count ? "★".repeat(Math.round(average)) + "☆".repeat(5 - Math.round(average)) : "☆☆☆☆☆"}</p><small>${count} ulasan terverifikasi</small></div><div class="review-rating-breakdown">${ratingRows}</div><div class="review-action-panel">${actionMarkup}</div></div>
    <div class="product-reviews-list">${reviewCards || '<p class="product-reviews-empty">Belum ada ulasan. Jadilah pelanggan pertama yang berbagi pengalaman.</p>'}</div>`;

  const openButton = section.querySelector("#openProductReviewForm");
  const form = section.querySelector("#productReviewForm");
  openButton?.addEventListener("click", () => {
    form.hidden = !form.hidden;
    if (!form.hidden) section.querySelector("#productReviewComment").focus();
  });
  section.querySelectorAll("[data-review-rating]").forEach((button) => button.addEventListener("click", () => {
    const rating = Number(button.dataset.reviewRating);
    section.querySelector("#productReviewRating").value = String(rating);
    section.querySelectorAll("[data-review-rating]").forEach((star) => {
      const selected = Number(star.dataset.reviewRating) <= rating;
      star.classList.toggle("is-selected", selected);
      star.textContent = selected ? "★" : "☆";
      star.setAttribute("aria-pressed", String(Number(star.dataset.reviewRating) === rating));
    });
  }));
  form?.addEventListener("submit", submitProductReview);
}

async function loadProductReviews() {
  const section = detailContainer.querySelector("#productReviews");
  if (!section || !produkAktif?.id) return;
  const productId = produkAktif.id;
  const requestId = ++productReviewRequest;
  const client = window.urbannSupabaseClient;
  if (!client) {
    section.querySelector(".product-reviews-loading").textContent = "Ulasan belum dapat dimuat. Silakan muat ulang halaman.";
    return;
  }
  const { data, error } = await client.rpc("get_product_review_summary", { p_product_id: productId });
  if (requestId !== productReviewRequest || productId !== produkAktif?.id) return;
  if (error) {
    section.querySelector(".product-reviews-loading").textContent = "Ulasan belum dapat dimuat saat ini.";
    return;
  }
  productReviewSummary = data || {};
  renderProductReviews(productReviewSummary);
}

async function submitProductReview(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const status = form.querySelector("#productReviewSubmitStatus");
  const submitButton = form.querySelector(".review-submit-button");
  const rating = Number(form.querySelector("#productReviewRating").value);
  const reviewText = form.querySelector("#productReviewComment").value.trim();
  if (!rating) {
    status.textContent = "Pilih rating bintang terlebih dahulu.";
    return;
  }
  submitButton.disabled = true;
  submitButton.textContent = "Mengirim ulasan…";
  const { error } = await window.urbannSupabaseClient.rpc("submit_verified_product_review", {
    p_product_id: produkAktif.id,
    p_rating: rating,
    p_review_text: reviewText,
  });
  if (error) {
    status.textContent = error.message || "Ulasan belum berhasil dikirim. Silakan coba lagi.";
    submitButton.disabled = false;
    submitButton.textContent = "Kirim ulasan";
    return;
  }
  await loadProductReviews();
}

function hargaRupiah(nilai) {
  return nilai == null ? "Segera tersedia" : `Rp ${nilai.toLocaleString("id-ID")}`;
}

function setMeta(selector, attribute, value) {
  let element = document.head.querySelector(selector);
  if (!element) {
    element = document.createElement("meta");
    element.setAttribute(attribute, "");
    document.head.appendChild(element);
  }
  element.setAttribute(attribute, value);
}

function deskripsiSeoProduk() {
  if (!produkAktif) return "";
  return [produkAktif.deskripsi, produkAktif.detailProduk?.Bahan, produkAktif.detailProduk?.Model]
    .map((value) => String(value || "").trim())
    .filter((value) => value && value.toLocaleLowerCase("id-ID") !== "deskripsi produk akan ditambahkan.")
    .join(" ")
    .replace(/\s+/g, " ")
    .slice(0, 300);
}

function perbaruiDataTerstruktur(productUrl) {
  const existing = document.getElementById("productStructuredData");
  if (!produkAktif) {
    existing?.remove();
    return;
  }

  const images = [...new Set(produkAktif.varianWarna.flatMap((variant) => variant.fotos?.length ? variant.fotos : [variant.foto]).filter(Boolean))]
    .map((image) => detailSafeImageUrl(image))
    .filter(Boolean)
    .map((image) => new URL(image, window.location.href).href);
  const allStockValues = produkAktif.varianWarna.flatMap((variant) => Object.values(variant.stok || {}));
  const stockValues = allStockValues.filter((stock) => typeof stock === "number");
  const productDescription = deskripsiSeoProduk();
  const product = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: produkAktif.nama,
    brand: { "@type": "Brand", name: "Urbann Attier" },
    url: productUrl.href,
  };
  if (produkAktif.sku) product.sku = produkAktif.sku;
  if (produkAktif.kategori) product.category = produkAktif.kategori;
  if (productDescription) product.description = productDescription;
  if (images.length) product.image = images;

  if (Number.isFinite(Number(produkAktif.harga)) && produkAktif.harga != null) {
    const offer = {
      "@type": "Offer",
      url: productUrl.href,
      priceCurrency: "IDR",
      price: String(Number(produkAktif.harga)),
      itemCondition: "https://schema.org/NewCondition",
    };
    if (stockValues.length && stockValues.length === allStockValues.length) {
      offer.availability = stockValues.some((stock) => stock > 0)
        ? "https://schema.org/InStock"
        : "https://schema.org/OutOfStock";
    }
    product.offers = offer;
  }

  const script = existing || document.head.appendChild(document.createElement("script"));
  script.id = "productStructuredData";
  script.type = "application/ld+json";
  script.textContent = JSON.stringify(product);
}

function perbaruiJudulProduk() {
  const heading = document.getElementById("namaProduk");
  const metaDescription = document.querySelector('meta[name="description"]');
  const canonical = document.querySelector('link[rel="canonical"]');

  if (!produkAktif) {
    document.title = "Produk tidak ditemukan | Urbann Attier";
    if (heading) heading.textContent = "Produk tidak ditemukan";
    setMeta('meta[name="robots"]', "name", "noindex, follow");
    if (metaDescription) {
      metaDescription.content = "Produk yang Anda cari tidak tersedia di Urbann Attier.";
    }
    return;
  }

  const productIdentifier = encodeURIComponent(produkAktif.slug || produkAktif.id);
  const isStaticProductPage = /^\/produk\/[^/]+\/?$/.test(window.location.pathname);
  const productUrl = isStaticProductPage
    ? new URL(`/produk/${productIdentifier}/`, "https://urbannattier.com")
    : new URL(`/detail-produk.html?slug=${productIdentifier}`, "https://urbannattier.com");
  const canonicalUrl = canonical || document.head.appendChild(document.createElement("link"));
  canonicalUrl.rel = "canonical";
  canonicalUrl.href = productUrl.href;
  document.title = `${produkAktif.nama} | Gamis Wanita Urbann Attier`;
  if (heading) heading.textContent = produkAktif.nama;
  const description = deskripsiSeoProduk() || `Lihat ${produkAktif.nama}, koleksi gamis Urbann Attier. Periksa pilihan warna, ukuran, dan harga yang tersedia.`;
  if (metaDescription) {
    metaDescription.content = description;
  }
  setMeta('meta[property="og:type"]', "property", "product");
  setMeta('meta[property="og:title"]', "property", document.title);
  setMeta('meta[property="og:description"]', "property", description);
  setMeta('meta[property="og:url"]', "property", productUrl.href);
  const previewImage = produkAktif.varianWarna[0]?.foto;
  const safePreviewImage = previewImage ? detailSafeImageUrl(previewImage) : "";
  if (safePreviewImage) setMeta('meta[property="og:image"]', "property", new URL(safePreviewImage, window.location.href).href);
  setMeta('meta[name="twitter:card"]', "name", previewImage ? "summary_large_image" : "summary");
  perbaruiDataTerstruktur(productUrl);
}

function renderDetail() {
  perbaruiJudulProduk();

  if (!produkAktif) {
    detailContainer.innerHTML = `
      <a class="detail-kembali" href="/index.html#produk">&larr; Kembali ke koleksi</a>
      <h1 class="detail-page-title">Produk tidak ditemukan</h1>
      <p>Produk yang Anda cari tidak tersedia. Silakan kembali ke halaman koleksi.</p>
    `;
    return;
  }

  if (!window.urbannStaticProductViewTracked && !trackedProductViews.has(produkAktif.id)) {
    const productId = String(produkAktif.sku || produkAktif.id);
    const item = {
      item_id: productId,
      item_name: produkAktif.nama,
      ...(produkAktif.kategori ? { item_category: produkAktif.kategori } : {}),
      quantity: 1,
      ...(Number.isFinite(Number(produkAktif.harga)) && produkAktif.harga != null
        ? { price: Number(produkAktif.harga) }
        : {}),
    };
    const eventParameters = {
      currency: "IDR",
      ...(Number.isFinite(Number(produkAktif.harga)) && produkAktif.harga != null
        ? { value: Number(produkAktif.harga) }
        : {}),
      items: [item],
    };

    // Mark before dispatch so catalog refreshes cannot send duplicate views.
    trackedProductViews.add(produkAktif.id);
    if (typeof window.urbannTrack === "function") {
      window.urbannTrack("view_item", eventParameters);
    } else if (typeof window.fbq === "function") {
      // Fallback: keep Meta ViewContent working even if the GA4 helper is unavailable.
      window.fbq("track", "ViewContent", {
        content_type: "product",
        content_ids: [productId],
        content_name: produkAktif.nama,
        contents: [{ id: productId, quantity: 1 }],
        currency: "IDR",
        ...(Number.isFinite(Number(produkAktif.harga)) && produkAktif.harga != null
          ? { value: Number(produkAktif.harga) }
          : {}),
      });
    }
  }

  const foto = warnaAktif?.foto || "";
  const jumlahSeriWarna = produkAktif.varianWarna.length;
  const jumlahSeriUkuran = produkAktif.ukuran.length;
  const pilihanWarna = produkAktif.varianWarna
    .map(
      (varian, index) => `
        <button
          class="detail-thumbnail ${index === 0 ? "aktif" : ""}"
          type="button"
          data-warna-index="${index}"
          aria-label="Lihat warna ${detailEscapeHtml(varian.nama)}"
          aria-pressed="${index === 0}"
        >
          <img src="${detailEscapeHtml(detailSafeImageUrl(varian.foto))}" alt="${detailEscapeHtml(produkAktif.nama)} warna ${detailEscapeHtml(varian.nama)}" loading="lazy">
          <span>${detailEscapeHtml(varian.nama)}</span>
        </button>
      `,
    )
    .join("");

  const ukuranButtons = produkAktif.ukuran
    .map(
      (ukuran) => `
        <button class="opsi-btn" type="button" data-ukuran="${detailEscapeHtml(ukuran)}" aria-pressed="false">
          ${detailEscapeHtml(ukuran)}
        </button>
      `,
    )
    .join("");

  const detailProduk = Object.entries(produkAktif.detailProduk || {}).filter(([, nilai]) => nilai != null && nilai !== "")
    .map(
      ([label, nilai]) => `
        <div class="detail-spec-row">
        <dt>${detailEscapeHtml(label)}</dt>
        <dd>${detailEscapeHtml(nilai)}</dd>
        </div>
      `,
    )
    .join("");

  const barisUkuran = (produkAktif.ukuranDetail || [])
    .map(
      (item) => `
        <tr>
          <th scope="row">${detailEscapeHtml(item.ukuran)}</th>
          <td>${detailEscapeHtml(item.lingkarDada ?? "—")}</td>
          <td>${detailEscapeHtml(item.panjangGamis ?? "—")}</td>
          <td>${detailEscapeHtml(item.panjangLengan ?? "—")}</td>
        </tr>
      `,
    )
    .join("");

  detailContainer.innerHTML = `
    <a class="detail-kembali" href="/index.html#produk">&larr; Kembali ke koleksi</a>
    <div class="detail-title-actions"><h1 id="namaProduk" class="detail-page-title">${detailEscapeHtml(produkAktif.nama)}</h1><button class="detail-favorite-toggle" type="button" data-favorite-toggle data-product-id="${detailEscapeHtml(produkAktif.id)}" data-product-name="${detailEscapeHtml(produkAktif.nama)}" aria-label="Simpan ${detailEscapeHtml(produkAktif.nama)} ke favorit" aria-pressed="false">♡ <span>Simpan ke favorit</span></button></div>

    <div class="detail-wrapper">
      <div class="detail-galeri">
        <figure class="detail-img">
          <img id="fotoUtama" src="${detailEscapeHtml(detailSafeImageUrl(foto))}" alt="${detailEscapeHtml(produkAktif.nama)} warna ${detailEscapeHtml(warnaAktif?.nama || "")}">
        </figure>
        <div class="detail-photo-thumbnails" id="detailPhotoThumbnails"></div>
        <p class="detail-gallery-label">Foto tersedia berdasarkan warna</p>
      </div>

      <div class="detail-info">
        <div class="detail-price-list" aria-label="Pilihan harga">
          <div class="detail-price-row">
            <span>Harga ecer</span>
            <strong>${hargaRupiah(produkAktif.harga)}</strong>
          </div>
          <div class="detail-price-row">
            <span>Harga grosir</span>
            <strong>${hargaRupiah(produkAktif.hargaGrosir)}</strong>
          </div>
          <div class="detail-price-row">
            <span>Harga serian</span>
            <strong>${hargaRupiah(produkAktif.hargaSerian)}</strong>
          </div>
        </div>

        <section class="detail-terms" aria-labelledby="detailTermsTitle">
          <h2 id="detailTermsTitle">Syarat dan ketentuan pembelian</h2>
          <ul>
            <li><strong>Ecer:</strong> minimal pembelian 1 pcs.</li>
            <li><strong>Serian:</strong> minimal membeli 1 seri warna atau seri ukuran lengkap; jumlah pcs mengikuti varian yang tersedia.</li>
            <li><strong>Grosir:</strong> berlaku untuk pembelian ${detailEscapeHtml(produkAktif.grosirMinimal || 20)} pcs atau lebih.</li>
          </ul>
        </section>

        <div class="opsi-group">
          <p class="opsi-label">Pilih warna: <strong id="namaWarnaAktif">${detailEscapeHtml(warnaAktif?.nama || "")}</strong></p>
          <div class="detail-color-list">${pilihanWarna}</div>
        </div>

        <div class="opsi-group">
          <p class="opsi-label">Pilih ukuran:</p>
          <div class="opsi-list">${ukuranButtons}</div>
        </div>

        <section class="detail-purchase" aria-labelledby="purchaseTitle">
          <h2 id="purchaseTitle">Jumlah dan jenis pembelian</h2>
          <label for="jenisPembelian">Pilih skema pembelian</label>
          <select id="jenisPembelian">
            <option value="ecer">Ecer / satuan</option>
            <option value="seri-warna">Seri warna · ${jumlahSeriWarna} pcs per seri</option>
            <option value="seri-ukuran">Seri ukuran · ${jumlahSeriUkuran} pcs per seri</option>
          </select>

          <label for="jumlahPembelian">Jumlah pembelian (pcs)</label>
          <input id="jumlahPembelian" type="number" min="1" step="1" value="1" inputmode="numeric">
          <p class="detail-purchase-help" id="infoPembelian" aria-live="polite">
            Harga ecer berlaku mulai 1 pcs. Harga grosir otomatis diterapkan saat jumlah mencapai ${detailEscapeHtml(produkAktif.grosirMinimal || 20)} pcs.
          </p>
          <p class="detail-purchase-summary" id="ringkasanPembelian" aria-live="polite"></p>

          <div class="detail-current-pricing" aria-live="polite">
            <p><span>Harga yang berlaku</span><strong id="jenisHargaAktif">Harga ecer</strong></p>
            <p><span>Harga per pcs</span><strong id="hargaAktif">${hargaRupiah(produkAktif.harga)}</strong></p>
            <p class="detail-subtotal"><span>Subtotal</span><strong id="subtotalAktif">${hargaRupiah(produkAktif.harga)}</strong></p>
            <p class="detail-packaging-fee"><span>Biaya pengemasan <small>(per pesanan)</small></span><strong>${BIAYA_PENGEMASAN == null ? "Akan dikonfirmasi" : hargaRupiah(BIAYA_PENGEMASAN)}</strong></p>
          </div>
        </section>

        <p class="detail-stock" id="detailStock" aria-live="polite">
          Stok: data warna dan ukuran ini belum diisi.
        </p>

        <div class="detail-description">
          <h2>Deskripsi produk</h2>
          <p>${detailEscapeHtml(produkAktif.deskripsi)}</p>
          <dl class="detail-spec-list">${detailProduk}</dl>

          <h3 class="size-guide-title">Detail ukuran</h3>
          <div class="size-table-wrap">
            <table class="size-table">
              <caption>Ukuran produk dalam sentimeter (cm)</caption>
              <thead>
                <tr>
                  <th scope="col">Size</th>
                  <th scope="col">Lingkar dada</th>
                  <th scope="col">Panjang gamis</th>
                  <th scope="col">Panjang lengan</th>
                </tr>
              </thead>
              <tbody>${barisUkuran}</tbody>
            </table>
          </div>
        </div>

        <div class="detail-purchase-actions">
          <button class="btn btn-primary btn-add-cart" id="btnTambahKeranjang" type="button">Tambah ke keranjang</button>
          <button class="btn btn-secondary btn-checkout-now" id="btnCheckoutSekarang" type="button">Checkout sekarang</button>
        </div>
        <p class="cart-action-status" id="cartActionStatus" role="status" aria-live="polite"></p>
        <a class="cart-view-link" href="/keranjang.html">
          Lihat keranjang (<span class="cart-count" data-cart-count>0</span>)
        </a>
        <p class="detail-payment-note">
          Ongkir dan pembayaran dikonfirmasi admin melalui WhatsApp.
        </p>
      </div>
    </div>
    <section class="product-reviews" id="productReviews" aria-labelledby="productReviewsTitle">
      <div class="product-reviews-loading"><p class="review-eyebrow">PENGALAMAN PELANGGAN</p><h2 id="productReviewsTitle">Ulasan pembeli</h2><p>Memuat ulasan produk…</p></div>
    </section>
  `;

  renderPhotoSelection();
  pasangEventDetail();
  window.UrbannFavorites?.render(detailContainer);
  loadProductReviews();
}

function renderPhotoSelection() {
  const images = warnaAktif?.fotos?.length ? warnaAktif.fotos : [warnaAktif?.foto].filter(Boolean);
  fotoAktifIndex = Math.min(fotoAktifIndex, Math.max(0, images.length - 1));
  const mainImage = detailContainer.querySelector("#fotoUtama");
  const thumbnails = detailContainer.querySelector("#detailPhotoThumbnails");
  if (!mainImage || !thumbnails) return;
  mainImage.src = detailSafeImageUrl(images[fotoAktifIndex] || "");
  mainImage.alt = `${produkAktif.nama} warna ${warnaAktif?.nama || ""}`;
  thumbnails.innerHTML = images.length > 1 ? images.map((image, index) => `
    <button class="detail-photo-thumb ${index === fotoAktifIndex ? "aktif" : ""}" type="button" data-photo-index="${index}" aria-label="Lihat foto ${index + 1} warna ${detailEscapeHtml(warnaAktif.nama)}" aria-pressed="${index === fotoAktifIndex}">
      <img src="${detailEscapeHtml(detailSafeImageUrl(image))}" alt="" loading="lazy">
    </button>`).join("") : "";
  thumbnails.querySelectorAll("[data-photo-index]").forEach((button) => {
    button.addEventListener("click", () => {
      fotoAktifIndex = Number(button.dataset.photoIndex);
      renderPhotoSelection();
    });
  });
}

function pasangEventDetail() {
  detailContainer.querySelectorAll("[data-warna-index]").forEach((button) => {
    button.addEventListener("click", () => {
      const index = Number(button.dataset.warnaIndex);
      warnaAktif = produkAktif.varianWarna[index];
      fotoAktifIndex = 0;
      renderPhotoSelection();
      detailContainer.querySelector("#namaWarnaAktif").textContent = warnaAktif.nama;

      detailContainer.querySelectorAll("[data-warna-index]").forEach((tombol) => {
        const terpilih = Number(tombol.dataset.warnaIndex) === index;
        tombol.classList.toggle("aktif", terpilih);
        tombol.setAttribute("aria-pressed", String(terpilih));
      });
      perbaruiStok();
      perbaruiRingkasanPembelian();
    });
  });

  detailContainer.querySelectorAll("[data-ukuran]").forEach((button) => {
    button.addEventListener("click", () => {
      ukuranAktif = button.dataset.ukuran;
      detailContainer.querySelectorAll("[data-ukuran]").forEach((tombol) => {
        const terpilih = tombol.dataset.ukuran === ukuranAktif;
        tombol.classList.toggle("opsi-aktif", terpilih);
        tombol.setAttribute("aria-pressed", String(terpilih));
      });
      perbaruiStok();
      perbaruiRingkasanPembelian();
    });
  });

  const jenisPembelian = detailContainer.querySelector("#jenisPembelian");
  const jumlahPembelian = detailContainer.querySelector("#jumlahPembelian");

  jenisPembelian.addEventListener("change", () => {
    const jumlahSatuSeri = hitungJumlahSatuSeri(jenisPembelian.value);
    if (jenisPembelian.value === "ecer") {
      jumlahPembelian.min = "1";
      jumlahPembelian.step = "1";
      jumlahPembelian.value = "1";
    } else {
      jumlahPembelian.min = String(jumlahSatuSeri);
      jumlahPembelian.step = String(jumlahSatuSeri);
      jumlahPembelian.value = String(jumlahSatuSeri);
    }
    perbaruiRingkasanPembelian();
  });

  jumlahPembelian.addEventListener("input", () => {
    if (jenisPembelian.value === "ecer") perbaruiRingkasanPembelian();
  });
  jumlahPembelian.addEventListener("change", perbaruiRingkasanPembelian);
  detailContainer.querySelector("#btnTambahKeranjang").addEventListener("click", tambahKeKeranjang);
  detailContainer.querySelector("#btnCheckoutSekarang").addEventListener("click", async () => {
    const pilihan = buatPilihanPembelian();
    if (!pilihan.ok) {
      detailContainer.querySelector("#cartActionStatus").textContent = pilihan.message;
      return;
    }
    const hasil = UrbannCart.setDirectCheckoutItems([pilihan.item]);
    detailContainer.querySelector("#cartActionStatus").textContent = hasil.message;
    if (!hasil.ok) return;
    try {
      sessionStorage.setItem("urbann-attier-checkout-source", "direct");
    } catch {
      detailContainer.querySelector("#cartActionStatus").textContent = "Sesi checkout tidak dapat disimpan. Periksa pengaturan browser lalu coba lagi.";
      return;
    }
    window.location.href = "/checkout.html?source=direct";
  });
  perbaruiRingkasanPembelian();
  UrbannCart.updateBadges();
}

function tambahKeKeranjang() {
  const pilihan = buatPilihanPembelian();
  if (!pilihan.ok) {
    detailContainer.querySelector("#cartActionStatus").textContent = pilihan.message;
    return false;
  }
  const hasil = UrbannCart.add(pilihan.item);
  pelacakanTambahKeranjangTerakhir = hasil.analyticsTracking || Promise.resolve(false);

  detailContainer.querySelector("#cartActionStatus").textContent = hasil.message;
  UrbannCart.updateBadges();
  return hasil.ok;
}

function buatPilihanPembelian() {
  if (!ukuranAktif) return { ok: false, message: "Pilih ukuran terlebih dahulu." };
  if (!produkAktif || !warnaAktif) return { ok: false, message: "Produk atau warna belum tersedia. Muat ulang halaman lalu coba lagi." };

  return {
    ok: true,
    item: {
      productId: produkAktif.id,
      mode: detailContainer.querySelector("#jenisPembelian").value,
      color: warnaAktif.nama,
      size: ukuranAktif,
      quantity: Number.parseInt(detailContainer.querySelector("#jumlahPembelian").value, 10),
    },
  };
}

function hitungJumlahSatuSeri(jenis) {
  if (jenis === "seri-warna") return produkAktif.varianWarna.length;
  if (jenis === "seri-ukuran") return produkAktif.ukuran.length;
  return 1;
}

function perbaruiRingkasanPembelian() {
  const jenis = detailContainer.querySelector("#jenisPembelian").value;
  const inputJumlah = detailContainer.querySelector("#jumlahPembelian");
  const info = detailContainer.querySelector("#infoPembelian");
  const jumlahSatuSeri = hitungJumlahSatuSeri(jenis);
  let jumlah = Math.max(1, Number.parseInt(inputJumlah.value, 10) || 1);

  if (jenis !== "ecer") {
    jumlah = Math.max(jumlahSatuSeri, Math.ceil(jumlah / jumlahSatuSeri) * jumlahSatuSeri);
    inputJumlah.min = String(jumlahSatuSeri);
    inputJumlah.step = String(jumlahSatuSeri);
    inputJumlah.value = String(jumlah);
    info.textContent = `Jumlah harus kelipatan ${jumlahSatuSeri} pcs agar setiap seri lengkap. Harga grosir otomatis berlaku mulai ${Number(produkAktif.grosirMinimal) || 20} pcs.`;
  } else {
    inputJumlah.min = "1";
    inputJumlah.step = "1";
    inputJumlah.value = String(jumlah);
    info.textContent = jumlah >= (Number(produkAktif.grosirMinimal) || 20)
      ? `Jumlah ${produkAktif.grosirMinimal || 20} pcs atau lebih otomatis memakai harga grosir.`
      : `Harga ecer berlaku untuk pembelian satuan. Pilih seri lengkap untuk harga serian. Harga grosir otomatis berlaku mulai ${Number(produkAktif.grosirMinimal) || 20} pcs.`;
  }

  let tier = "ecer";
  let labelTier = "Harga ecer";
  let hargaPerPcs = produkAktif.harga;
  if (jumlah >= (Number(produkAktif.grosirMinimal) || 20)) {
    tier = "grosir";
    labelTier = "Harga grosir";
    hargaPerPcs = produkAktif.hargaGrosir;
  } else if (jenis !== "ecer") {
    tier = "serian";
    labelTier = "Harga serian";
    hargaPerPcs = produkAktif.hargaSerian;
  }

  detailContainer.querySelector("#jenisHargaAktif").textContent = labelTier;
  detailContainer.querySelector("#hargaAktif").textContent = hargaRupiah(hargaPerPcs);
  detailContainer.querySelector("#subtotalAktif").textContent =
    hargaPerPcs == null ? "Segera tersedia" : hargaRupiah(hargaPerPcs * jumlah);

  const ringkasan = detailContainer.querySelector("#ringkasanPembelian");
  if (jenis === "seri-warna") {
    ringkasan.textContent = `Isi pesanan: ${jumlah / jumlahSatuSeri} seri warna (${produkAktif.varianWarna.map((warna) => warna.nama).join(", ")}), ukuran ${ukuranAktif || "pilih ukuran"}.`;
  } else if (jenis === "seri-ukuran") {
    ringkasan.textContent = `Isi pesanan: ${jumlah / jumlahSatuSeri} seri ukuran, warna ${warnaAktif?.nama || "pilih warna"} (${produkAktif.ukuran.join(", ")}).`;
  } else {
    ringkasan.textContent = `Isi pesanan: ${jumlah} pcs, warna ${warnaAktif?.nama || "-"}, ukuran ${ukuranAktif || "belum dipilih"}.`;
  }

  detailContainer.querySelector(".detail-stock").dataset.tier = tier;
}

function perbaruiStok() {
  const statusStok = detailContainer.querySelector("#detailStock");
  if (!ukuranAktif) {
    statusStok.textContent = "Pilih ukuran untuk melihat stok.";
    return;
  }

  const stok = warnaAktif?.stok?.[ukuranAktif];
  if (typeof stok === "number") {
    statusStok.textContent = stok > 0 ? `Stok ${warnaAktif.nama}, ukuran ${ukuranAktif}: ${stok} pcs.` : "Stok untuk pilihan ini habis.";
  } else {
    statusStok.textContent = `Stok ${warnaAktif?.nama || ""}, ukuran ${ukuranAktif}: belum diisi.`;
  }
}

window.URBANN_PRODUCTS_READY.then((products) => {
  const params = new URLSearchParams(window.location.search);
  const pathMatch = window.location.pathname.match(/^\/produk\/([^/]+)\/?$/);
  const productSlug = params.get("slug") || (pathMatch ? decodeURIComponent(pathMatch[1]) : null);
  const idProduk = Number(params.get("id") || productSlug);
  produkAktif = products.find((item) => productSlug ? item.slug === productSlug : item.id === idProduk) || null;
  warnaAktif = produkAktif?.varianWarna[0] || null;
  renderDetail();
}).catch(() => {
  produkAktif = null;
  renderDetail();
});

window.addEventListener("urbann:catalog-updated", (event) => {
  if (!produkAktif) return;
  const previousProductId = produkAktif.id;
  const previousColor = warnaAktif?.nama;
  const previousSize = ukuranAktif;
  const previousMode = detailContainer.querySelector("#jenisPembelian")?.value || "ecer";
  const previousQuantity = detailContainer.querySelector("#jumlahPembelian")?.value || "1";
  produkAktif = event.detail.find((item) => item.id === previousProductId) || null;
  if (!produkAktif) {
    warnaAktif = null;
    renderDetail();
    return;
  }
  warnaAktif = produkAktif.varianWarna.find((item) => item.nama === previousColor) || produkAktif.varianWarna[0] || null;
  ukuranAktif = produkAktif.ukuran.includes(previousSize) ? previousSize : "";
  fotoAktifIndex = 0;
  renderDetail();
  const purchaseMode = detailContainer.querySelector("#jenisPembelian");
  purchaseMode.value = previousMode;
  purchaseMode.dispatchEvent(new Event("change"));
  detailContainer.querySelector("#jumlahPembelian").value = previousQuantity;
  if (ukuranAktif) {
    const sizeButton = [...detailContainer.querySelectorAll("[data-ukuran]")].find((button) => button.dataset.ukuran === ukuranAktif);
    sizeButton?.click();
  } else {
    perbaruiStok();
    perbaruiRingkasanPembelian();
  }
});
