(() => {
  const storageKey = "urbann-attier-favorites-v1";
  const guestIds = readGuestIds();
  let savedIds = new Set(guestIds);
  let currentUser = null;
  let supabaseClient = window.urbannSupabaseClient || null;
  let toastTimer = null;

  function readGuestIds() {
    try {
      const stored = JSON.parse(localStorage.getItem(storageKey) || "[]");
      return [...new Set((Array.isArray(stored) ? stored : []).map(Number).filter(Number.isSafeInteger))];
    } catch {
      return [];
    }
  }

  function writeGuestIds(ids) {
    try {
      if (ids.length) localStorage.setItem(storageKey, JSON.stringify(ids));
      else localStorage.removeItem(storageKey);
    } catch {
      announce("Penyimpanan browser tidak tersedia. Favorit mungkin tidak tersimpan setelah halaman ditutup.");
    }
  }

  function announce(message) {
    let toast = document.querySelector("#favoriteToast");
    if (!toast) {
      toast = document.createElement("p");
      toast.id = "favoriteToast";
      toast.className = "favorite-toast";
      toast.setAttribute("role", "status");
      toast.setAttribute("aria-live", "polite");
      document.body.append(toast);
    }
    toast.textContent = message;
    toast.classList.add("is-visible");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove("is-visible"), 2800);
  }

  function updateButtons(root = document) {
    root.querySelectorAll?.("[data-favorite-toggle]").forEach((button) => {
      const productId = Number(button.dataset.productId);
      const isSaved = savedIds.has(productId);
      const name = button.dataset.productName || "produk ini";
      button.classList.toggle("is-favorite", isSaved);
      button.setAttribute("aria-pressed", String(isSaved));
      button.setAttribute("aria-label", `${isSaved ? "Hapus" : "Simpan"} ${name} ${isSaved ? "dari" : "ke"} favorit`);
      if (button.classList.contains("detail-favorite-toggle")) {
        button.innerHTML = `<span aria-hidden="true">${isSaved ? "♥" : "♡"}</span><span>${isSaved ? "Tersimpan di favorit" : "Simpan ke favorit"}</span>`;
      } else {
        button.textContent = isSaved ? "♥" : "♡";
      }
    });
    root.querySelectorAll?.("[data-favorites-count]").forEach((counter) => {
      counter.textContent = String(savedIds.size);
    });
    document.querySelector(".nav-favorites")?.setAttribute("aria-label", `Buka produk favorit, ${savedIds.size} produk`);
  }

  function publish() {
    updateButtons();
    window.dispatchEvent(new CustomEvent("urbann:favorites-updated", {
      detail: { productIds: [...savedIds], count: savedIds.size, signedIn: Boolean(currentUser) },
    }));
  }

  async function syncForUser(user, force = false) {
    if (!user) {
      currentUser = null;
      savedIds = new Set(readGuestIds());
      publish();
      return;
    }
    if (!force && currentUser?.id === user.id) return;
    currentUser = user;
    const guestFavorites = readGuestIds();
    const { data, error } = await supabaseClient.from("product_favorites").select("product_id").eq("user_id", user.id);
    if (error) {
      savedIds = new Set(guestFavorites);
      publish();
      return;
    }
    const remoteIds = (data || []).map((row) => Number(row.product_id)).filter(Number.isSafeInteger);
    const mergedIds = [...new Set([...remoteIds, ...guestFavorites])];
    const localOnlyIds = guestFavorites.filter((id) => !remoteIds.includes(id));
    if (localOnlyIds.length) {
      const { error: syncError } = await supabaseClient.from("product_favorites").upsert(
        localOnlyIds.map((productId) => ({ user_id: user.id, product_id: productId })),
        { onConflict: "user_id,product_id" },
      );
      if (syncError) {
        savedIds = new Set(mergedIds);
        publish();
        return;
      }
    }
    writeGuestIds([]);
    savedIds = new Set(mergedIds);
    publish();
  }

  async function initialize() {
    if (!supabaseClient) {
      await new Promise((resolve) => {
        window.addEventListener("urbann:supabase-ready", resolve, { once: true });
        window.setTimeout(resolve, 4000);
      });
      supabaseClient = window.urbannSupabaseClient || null;
    }
    if (!supabaseClient) {
      publish();
      return;
    }

    const { data } = await supabaseClient.auth.getSession();
    await syncForUser(data?.session?.user || null, true);
    supabaseClient.auth.onAuthStateChange((_event, session) => {
      window.setTimeout(() => syncForUser(session?.user || null), 0);
    });
  }

  async function toggle(productIdValue) {
    const productId = Number(productIdValue);
    if (!Number.isSafeInteger(productId)) return;
    const wasSaved = savedIds.has(productId);
    if (wasSaved) savedIds.delete(productId);
    else savedIds.add(productId);
    publish();
    announce(wasSaved ? "Produk dihapus dari favorit." : "Produk disimpan ke favorit.");

    if (!currentUser || !supabaseClient) {
      writeGuestIds([...savedIds]);
      return;
    }

    const result = wasSaved
      ? await supabaseClient.from("product_favorites").delete().eq("product_id", productId)
      : await supabaseClient.from("product_favorites").upsert(
        { user_id: currentUser.id, product_id: productId },
        { onConflict: "user_id,product_id" },
      );
    if (result.error) {
      if (wasSaved) savedIds.add(productId);
      else savedIds.delete(productId);
      publish();
      announce("Favorit belum tersinkron. Muat ulang halaman lalu coba lagi.");
    }
  }

  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-favorite-toggle]");
    if (!button) return;
    event.preventDefault();
    toggle(button.dataset.productId);
  });

  window.UrbannFavorites = {
    ready: initialize(),
    render: updateButtons,
    toggle,
    has: (productId) => savedIds.has(Number(productId)),
    getIds: () => [...savedIds],
    isSignedIn: () => Boolean(currentUser),
  };
})();
