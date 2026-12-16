(() => {
  const welcomeDialog = document.getElementById("memberWelcome");
  if (!welcomeDialog || typeof welcomeDialog.showModal !== "function") return;

  const WELCOME_DIALOG_DELAY_MS = 3000;
  const authClient = window.urbannSupabaseClient || null;

  let closing = false;
  const finishWelcome = (afterClose) => {
    if (closing) return;
    if (!welcomeDialog.open) {
      afterClose?.();
      return;
    }

    closing = true;
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduceMotion) {
      welcomeDialog.close();
      closing = false;
      afterClose?.();
      return;
    }

    welcomeDialog.classList.add("is-leaving");
    window.setTimeout(() => {
      if (welcomeDialog.open) welcomeDialog.close();
      welcomeDialog.classList.remove("is-leaving");
      closing = false;
      afterClose?.();
    }, 480);
  };

  welcomeDialog.querySelectorAll("[data-welcome-continue]").forEach((button) => {
    button.addEventListener("click", () => finishWelcome());
  });

  document.getElementById("welcomeBrowseButton")?.addEventListener("click", () => {
    finishWelcome(() => document.getElementById("produk")?.scrollIntoView({ behavior: "smooth" }));
  });

  const bindWelcomeNavigation = (id) => {
    const link = document.getElementById(id);
    link?.addEventListener("click", (event) => {
      event.preventDefault();
      const destination = link.href;
      finishWelcome(() => window.location.assign(destination));
    });
  };
  bindWelcomeNavigation("welcomeRegisterButton");
  bindWelcomeNavigation("welcomeAffiliateButton");

  welcomeDialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    finishWelcome();
  });

  const shouldShowWelcome = async () => {
    if (!authClient) return true;

    try {
      const { data: sessionData, error: sessionError } = await authClient.auth.getSession();
      if (sessionError) return false;

      // Pengunjung tanpa sesi akun tetap dapat melihat panel sambutan.
      if (!sessionData?.session?.user) return true;

      // Akun member dan affiliate yang sudah disetujui tidak melihat promosi pendaftaran.
      const { data, error } = await authClient.rpc("should_show_member_welcome");
      if (error || typeof data !== "boolean") return false;
      return data;
    } catch {
      // Gagal memverifikasi status akun: jangan tampilkan promosi secara keliru.
      return false;
    }
  };

  const showWelcomeAfterSplash = async () => {
    if (welcomeDialog.open) return;
    const shouldShow = await shouldShowWelcome();
    if (!shouldShow) return;

    window.setTimeout(() => {
      if (!welcomeDialog.open) welcomeDialog.showModal();
    }, WELCOME_DIALOG_DELAY_MS);
  };

  document.addEventListener("urbann:opening-finished", showWelcomeAfterSplash, { once: true });
  if (document.body.classList.contains("opening-finished")) showWelcomeAfterSplash();
})();
