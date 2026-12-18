(() => {
  const grid = document.querySelector("#favoritesGrid");
  const syncNote = document.querySelector("#favoritesSyncNote");
  const escapeHtml = window.urbannEscapeHtml || ((value) => String(value ?? ""));
  const safeImageUrl = window.urbannSafeImageUrl || ((value) => value || "");

  function renderFavorites() {
    if (!grid || !window.UrbannFavorites) return;
    const favorites = window.UrbannFavorites.getIds()
      .map((id) => (window.urbannProducts || []).find((product) => Number(product.id) === Number(id)))
      .filter(Boolean);
    syncNote.textContent = window.UrbannFavorites.isSignedIn()
      ? `${favorites.length} produk tersimpan dan tersinkron dengan akun Anda.`
      : `${favorites.length} produk tersimpan di browser ini. Masuk ke akun untuk menyinkronkan favorit antarperangkat.`;

    if (!favorites.length) {
      grid.innerHTML = `<div class="favorites-empty"><span aria-hidden="true">♡</span><h2>Belum ada produk favorit</h2><p>Tekan ikon hati pada produk yang ingin Anda simpan.</p><a href="index.html#produk">Jelajahi koleksi</a></div>`;
      return;
    }

    grid.innerHTML = favorites.map((product) => {
      const image = safeImageUrl(product.varianWarna?.[0]?.foto);
      const productHref = `detail-produk.html?slug=${encodeURIComponent(product.slug || product.id)}`;
      return `<article class="favorite-product-card">
        <div class="favorite-product-image"><a href="${productHref}" aria-label="Lihat ${escapeHtml(product.nama)}"><img src="${escapeHtml(image)}" alt="${escapeHtml(product.nama)}" loading="lazy"></a>
          <button class="favorite-remove-button" type="button" data-favorite-toggle data-product-id="${escapeHtml(product.id)}" data-product-name="${escapeHtml(product.nama)}" aria-pressed="true" aria-label="Hapus ${escapeHtml(product.nama)} dari favorit">♥</button>
        </div>
        <div class="favorite-product-info"><p class="favorite-product-category">${escapeHtml(product.kategori || "Koleksi Urbann Attier")}</p><h2>${escapeHtml(product.nama)}</h2><p class="favorite-product-price">${product.harga == null ? "Segera tersedia" : `Rp ${Number(product.harga).toLocaleString("id-ID")}`}</p>
          <a class="favorite-product-link" href="${productHref}">Lihat produk</a>
        </div>
      </article>`;
    }).join("");
    window.UrbannFavorites.render(grid);
  }

  Promise.all([window.URBANN_PRODUCTS_READY || Promise.resolve([]), window.UrbannFavorites?.ready || Promise.resolve()])
    .then(renderFavorites)
    .catch(() => {
      syncNote.textContent = "Produk favorit belum dapat dimuat. Silakan muat ulang halaman.";
    });
  window.addEventListener("urbann:favorites-updated", renderFavorites);
  window.addEventListener("urbann:catalog-updated", renderFavorites);
})();
