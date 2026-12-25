/* Página de LUMINA en el celular: tu biblioteca (también sin conexión), la bandeja y vincular. */
(function () {
  const core = self.LuminaCore;
  const app = document.getElementById("app");
  const statusEl = document.getElementById("status");
  const toastEl = document.getElementById("toast");
  const sheet = document.getElementById("sheet");
  const PAGE = 60;
  const inboxUrls = new Map();
  const thumbUrls = new Map();
  let connection = { state: "checking" };
  let library = null;
  let libraryAt = 0;
  let syncing = false;
  const view = { tab: "library", query: "", folder: "all", shown: PAGE, detailId: null, draft: "" };

  const escapeHtml = (value) => String(value || "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const fold = (value) => String(value || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLocaleLowerCase("es");
  const ago = (time) => {
    const minutes = Math.round((Date.now() - time) / 60000);
    if (minutes < 1) return "ahora";
    if (minutes < 60) return `hace ${minutes} min`;
    const hours = Math.round(minutes / 60);
    return hours < 24 ? `hace ${hours} h` : `hace ${Math.round(hours / 24)} d`;
  };
  const TYPE_LABEL = { youtube: "Video", tiktok: "Video", instagram: "Publicación", x: "Publicación", reddit: "Publicación", web: "Página", article: "Artículo", image: "Imagen", pdf: "PDF", note: "Nota", audio: "Audio" };
  const typeLabel = (type) => TYPE_LABEL[type] || "Fuente";

  function toast(message) {
    toastEl.textContent = message;
    toastEl.classList.add("show");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => toastEl.classList.remove("show"), 2800);
  }

  function setStatus() {
    const copy = libraryAt ? ` · copia de ${ago(libraryAt)}` : "";
    const labels = {
      checking: "Comprobando tu Mac…",
      online: syncing ? "Conectado · actualizando…" : `Conectado con tu Mac${connection.name ? ` · ${connection.name}` : ""}`,
      away: `Sin conexión con tu Mac${copy}`,
      unpaired: "Sin vincular",
      revoked: "Este celular fue desvinculado",
    };
    statusEl.textContent = labels[connection.state] || "";
    statusEl.className = connection.state === "online" ? "online" : "";
  }

  async function loadLocal() {
    library = (await core.getMeta("library")) || null;
    libraryAt = (await core.getMeta("libraryAt")) || 0;
  }

  // Trae la biblioteca de la Mac (y antes manda lo pendiente). Fuera de casa no hace nada y se usa la copia.
  async function sync() {
    if (syncing || connection.state !== "online") return;
    syncing = true;
    setStatus();
    const result = await core.syncLibrary();
    syncing = false;
    if (result.state === "revoked") connection = { state: "revoked" };
    else if (result.state === "away") connection = { state: "away" };
    await loadLocal();
    await render();
  }

  async function sendNow({ quiet = false } = {}) {
    const button = document.getElementById("send");
    if (button) { button.disabled = true; button.textContent = "Enviando…"; }
    let result;
    if (navigator.serviceWorker && navigator.serviceWorker.controller) {
      result = await new Promise((resolve) => {
        const onMessage = (event) => { if (event.data && event.data.type === "flushed") { navigator.serviceWorker.removeEventListener("message", onMessage); resolve(event.data.result); } };
        navigator.serviceWorker.addEventListener("message", onMessage);
        navigator.serviceWorker.controller.postMessage("flush");
        setTimeout(() => resolve(null), 150000);
      });
    } else {
      result = await core.flush();
    }
    if (result) {
      if (result.state === "away") connection = { state: "away" };
      if (result.state === "revoked") connection = { state: "revoked" };
      if (quiet) { /* el panel de guardado ya cuenta cómo va */ }
      else if (result.sent) toast(result.sent === 1 ? "Ya está en tu Mac" : `${result.sent} ya están en tu Mac`);
      else if (result.state === "away" && result.pending) toast("En espera: se envía cuando tu Mac esté al alcance.");
    }
    inboxKey = ""; // el botón «Enviando…» debe volver a su estado
    await render();
    // Otra vez al minuto: para entonces el Mac ya le puso título, resumen e imagen.
    if (result && result.sent) for (const wait of [1500, 60000]) setTimeout(() => void sync(), wait);
  }

  // Nombre para reconocerlo en el Mac entre varios celulares (el modelo, si Android lo dice).
  async function deviceName() {
    try { const data = await navigator.userAgentData.getHighEntropyValues(["model"]); if (data.model) return data.model; } catch { /* el navegador no lo dice */ }
    return /iPhone/.test(navigator.userAgent) ? "iPhone" : "Celular";
  }

  function pairView() {
    app.innerHTML = `
      <section class="card">
        <p class="lead">Vincula este celular con LUMINA.</p>
        <ol class="steps muted">
          <li>En tu Mac, abre LUMINA → Ajustes → <b>Celular</b>.</li>
          <li>Pulsa <b>Generar código</b> y escribe aquí las 6 cifras.</li>
        </ol>
      </section>
      <form id="pair" class="card" style="display:grid;gap:12px">
        <input id="code" class="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="000000" aria-label="Código de 6 cifras">
        <button type="submit">Vincular</button>
        <p id="pair-error" class="muted" role="alert"></p>
      </form>`;
    document.getElementById("pair").addEventListener("submit", async (event) => {
      event.preventDefault();
      const code = document.getElementById("code").value.replace(/\D/g, "");
      const error = document.getElementById("pair-error");
      error.textContent = "";
      try {
        const response = await fetch("/api/mobile/pair", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code, name: await deviceName() }) });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "No se pudo vincular.");
        await core.setMeta("token", data.token);
        connection = await core.ping();
        toast("Celular vinculado");
        await render();
        if ((await core.list("queue")).length) await sendNow();
        await sync();
      } catch (cause) {
        error.textContent = cause instanceof TypeError ? "No se pudo hablar con tu Mac. ¿Estás en la Wi-Fi de casa?" : cause.message;
      }
    });
  }

  // Barra de abajo, al alcance del pulgar, con «+» en el centro para guardar.
  const ICON = {
    library: '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="9" rx="2"/><rect x="14" y="3" width="7" height="5" rx="2"/><rect x="14" y="12" width="7" height="9" rx="2"/><rect x="3" y="16" width="7" height="5" rx="2"/></svg>',
    ask: '<svg viewBox="0 0 24 24"><path d="M12 3l1.8 4.6L18.5 9l-4.7 1.6L12 15l-1.8-4.4L5.5 9l4.7-1.4z"/><path d="M18 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/></svg>',
    search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>',
    inbox: '<svg viewBox="0 0 24 24"><path d="M4 13l2.5-8h11L20 13v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z"/><path d="M4 13h4.5l1 2.5h5l1-2.5H20"/></svg>',
  };
  Object.assign(ICON, {
    camera: '<svg viewBox="0 0 24 24"><path d="M4 8h3.2l1.6-2.5h6.4L16.800 8H20a1 1 0 0 1 1 1v9.500a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.500" r="3.500"/></svg>',
    image: '<svg viewBox="0 0 24 24"><rect x="3" y="4.500" width="18" height="15" rx="2.500"/><circle cx="8.500" cy="9.800" r="1.600"/><path d="M4 17l5-4.500 3.500 3 3-2.500 5 4"/></svg>',
    file: '<svg viewBox="0 0 24 24"><path d="M6.500 3h7L19 8.500V20a1 1 0 0 1-1 1H6.500a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M13.500 3v5.500H19M9 13h6M9 16.500h4"/></svg>',
    link: '<svg viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.700 0l3-3a4 4 0 0 0-5.700-5.700l-1 1"/><path d="M14 10a4 4 0 0 0-5.700 0l-3 3A4 4 0 0 0 11 18.700l1-1"/></svg>',
    note: '<svg viewBox="0 0 24 24"><path d="M4.500 19.500l1-4L16 5a2.100 2.100 0 0 1 3 3L8.500 18.500z"/><path d="M14 7l3 3"/></svg>',
    send: '<svg viewBox="0 0 24 24"><path d="M12 19V5.500M6 11l6-6 6 6"/></svg>',
  });
  const kindIcon = (kind) => ICON[{ image: "image", url: "link", file: "file" }[kind] || "note"];
  function tabs(queueCount) {
    const tab = (id, label) => `<button role="tab" class="${view.tab === id ? "active" : ""}" data-tab="${id}" aria-selected="${view.tab === id}">${ICON[id]}<span>${label}</span>${id === "inbox" && queueCount ? `<b class="badge">${queueCount}</b>` : ""}</button>`;
    return `<nav class="dock" role="tablist">${tab("library", "Biblioteca")}${tab("search", "Buscar")}<button class="dock-add" id="add" aria-label="Guardar algo">+</button>${tab("ask", "Preguntar")}${tab("inbox", "Bandeja")}</nav>`;
  }

  const REJECTED = "LUMINA acepta fotos, PDF, audio y video de hasta 300 MB.";

  function addSheet() {
    const box = document.createElement("div");
    box.className = "add-sheet";
    box.innerHTML = `<div class="add-panel" role="dialog" aria-label="Guardar en LUMINA">
      <label class="add-opt"><span>${ICON.camera}</span><div><strong>Escanear o tomar foto</strong><small>Un libro, una nota, una pizarra: LUMINA lee el texto</small></div><input type="file" accept="image/*" capture="environment" hidden data-files></label>
      <label class="add-opt"><span>${ICON.image}</span><div><strong>Capturas y fotos</strong><small>Elige una o varias de tu galería</small></div><input type="file" accept="image/*" multiple hidden data-files></label>
      <label class="add-opt"><span>${ICON.file}</span><div><strong>PDF, audio o video</strong><small>LUMINA lo lee o lo transcribe</small></div><input type="file" accept="application/pdf,audio/*,video/*" multiple hidden data-files></label>
      <button class="add-opt" data-paste><span>${ICON.link}</span><div><strong>Pegar enlace</strong><small>Tweet, TikTok, web… lo que copiaste</small></div></button>
      <button class="add-opt" data-note><span>${ICON.note}</span><div><strong>Nota rápida</strong><small>Una idea antes de que se escape</small></div></button>
      <form class="add-note" hidden><textarea rows="4" placeholder="Escribe tu idea…"></textarea><button>Guardar nota</button></form>
    </div>`;
    document.body.appendChild(box);
    // El botón Atrás de Android cierra este panel en vez de salir de la app.
    history.pushState({ add: true }, "");
    const onBack = () => { window.removeEventListener("popstate", onBack); box.remove(); };
    window.addEventListener("popstate", onBack);
    const close = () => { if (!box.isConnected) return; box.remove(); history.back(); };
    box.addEventListener("click", (event) => { if (event.target === box) close(); });
    const done = async (share) => {
      if (share.rejected) toast(REJECTED);
      if (!share.count) return;
      close();
      await render();
      savePanel(share.batch);
      await sendNow({ quiet: true });
    };
    box.querySelectorAll("[data-files]").forEach((input) => input.addEventListener("change", async () => {
      const files = [...input.files];
      await done(await core.enqueueShare({ files }));
    }));
    box.querySelector("[data-paste]").addEventListener("click", async () => {
      let text = "";
      try { text = await navigator.clipboard.readText(); } catch { text = ""; }
      if (!core.firstUrl(text)) text = window.prompt("Pega el enlace", text) || "";
      if (!core.firstUrl(text)) { if (text) toast("No encontré un enlace en eso."); return; }
      await done(await core.enqueueShare({ text }));
    });
    const form = box.querySelector(".add-note");
    box.querySelector("[data-note]").addEventListener("click", () => { form.hidden = false; form.querySelector("textarea").focus(); });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const text = form.querySelector("textarea").value.trim();
      if (text) await done(await core.enqueueShare({ text }));
    });
  }

  // ---------- Biblioteca ----------

  function haystack(item) {
    if (!item._hay) item._hay = fold([item.title, item.author, item.gist, item.points.join(" "), item.takeaways.join(" "), item.imageText, item.tags.map((tag) => tag.name).join(" "), item.note ? item.note.content : "", item.highlights.map((h) => `${h.quote} ${h.note}`).join(" "), typeLabel(item.type)].join(" "));
    return item._hay;
  }

  function filtered() {
    if (!library) return [];
    let items = library.items;
    if (view.folder === "pinned") items = items.filter((item) => item.pinned);
    else if (view.folder === "pending") items = items.filter((item) => !item.consumedAt && item.type !== "note");
    else if (view.folder !== "all") items = items.filter((item) => item.folderIds.includes(view.folder));
    view.loose = false;
    const words = fold(view.query).split(/\s+/).filter(Boolean);
    // Sin palabras de relleno y sin plural: «celulares» también encuentra «celular».
    const useful = words.filter((word) => word.startsWith("#") || (word.length > 2 && !/^(para|por|con|del|las|los|una|unos|unas|que|como|sobre|algo)$/.test(word)));
    const terms = (useful.length ? useful : words).map((word) => word.startsWith("#") ? word : word.length > 5 ? word.replace(/(es|s)$/, "") : word.length > 3 ? word.replace(/s$/, "") : word);
    if (!terms.length) return items;
    const hits = (item) => terms.filter((term) => term.startsWith("#") ? item.tags.some((tag) => fold(tag.name).startsWith(term.slice(1))) : haystack(item).includes(term)).length;
    const scored = items.map((item) => [item, hits(item)]);
    const exact = scored.filter(([, score]) => score === terms.length);
    if (exact.length || terms.length === 1) return exact.map(([item]) => item);
    // Nada tiene todas las palabras: se muestra lo que tiene alguna, primero lo que más coincide.
    const near = scored.filter(([, score]) => score).sort((a, b) => b[1] - a[1]);
    view.loose = near.length > 0;
    return near.map(([item]) => item);
  }

  const brandClass = (item) => item.brand ? ` b-${item.brand}` : "";

  function card(item) {
    // Sin imagen (notas, hilos de texto): se ve el texto, como una tarjeta de lectura.
    const text = item.type === "note" ? (item.note ? item.note.content : item.title) : item.gist;
    const body = item.thumb
      ? `<span class="cover" data-thumb="${escapeHtml(item.id)}">${item.media === "video" ? `<i class="play-mark" aria-hidden="true">▶</i>` : ""}</span>`
      : `<p class="note-text">${escapeHtml((text || typeLabel(item.type)).slice(0, 220))}</p>`;
    return `<button class="tile${brandClass(item)}${item.thumb ? "" : " is-text"}${item.type === "note" ? " is-note" : ""}" data-open="${escapeHtml(item.id)}">
      ${body}
      <span class="tile-meta"><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.author || typeLabel(item.type))}${item.consumedAt ? " · leído" : ""}</small></span>
    </button>`;
  }

  function libraryView(queueCount) {
    if (!library) {
      app.innerHTML = `${tabs(queueCount)}<div class="card empty">${connection.state === "online" ? "Bajando tu biblioteca…" : connection.state === "checking" ? "Buscando tu Mac…" : "Todavía no hay copia en este celular. Abre la app en casa, con tu Mac encendida, y se descarga sola."}</div>`;
      bindTabs();
      return;
    }
    const folders = [{ id: "all", name: "Todo" }, { id: "pinned", name: "En mente" }, { id: "pending", name: "Sin leer" }, ...library.folders];
    const items = filtered();
    const visible = items.slice(0, view.shown);
    app.innerHTML = `${tabs(queueCount)}
      <div class="search"><input id="q" type="search" placeholder="${view.folder !== "all" && library.folders.find((f) => f.id === view.folder) ? `Buscar en ${escapeHtml(library.folders.find((f) => f.id === view.folder).name)}…` : "Busca en tu mente…"}" value="${escapeHtml(view.query)}" enterkeyhint="search" autocomplete="off"></div>
      <div class="chips">${folders.map((folder) => `<button class="chip${view.folder === folder.id ? " active" : ""}" data-folder="${escapeHtml(folder.id)}">${folder.color ? `<i style="border-color:${escapeHtml(folder.color)}"></i>` : ""}${escapeHtml(folder.name)}</button>`).join("")}</div>
      ${!view.query && view.folder === "all" && (library.daily || []).length ? `<section class="daily"><h2>Para repasar hoy</h2><div class="daily-row">${library.daily.map((idea) => `<button class="daily-card" data-open="${escapeHtml(idea.id)}"><blockquote>${escapeHtml(idea.quote.length > 220 ? `${idea.quote.slice(0, 217)}…` : idea.quote)}</blockquote><small>${idea.kind === "highlight" ? "Tu subrayado" : "Idea clave"} · ${escapeHtml(idea.title)}</small></button>`).join("")}</div></section>` : ""}
      ${view.loose ? `<p class="muted">Nada tiene todas esas palabras; esto es lo más cercano.</p>` : ""}
      ${view.query.trim().length > 2 ? `<button class="ask-this" id="ask-this">${ICON.ask}<span>Preguntar a LUMINA: «${escapeHtml(view.query.trim())}»</span></button>` : ""}
      ${items.length ? `<p class="count muted">${items.length === 1 ? "1 fuente" : `${items.length} fuentes`}</p><div class="grid">${visible.map(card).join("")}</div>${items.length > visible.length ? `<div class="row"><button class="soft" id="more">Ver más</button></div>` : ""}`
        : `<div class="card empty">${view.query ? "Nada coincide con esa búsqueda." : "Aquí no hay nada todavía."}</div>`}`;
    bindTabs();
    const input = document.getElementById("q");
    input.addEventListener("input", () => {
      view.query = input.value;
      view.shown = PAGE;
      clearTimeout(libraryView.timer);
      libraryView.timer = setTimeout(() => void render(), 180);
    });
    const askThis = document.getElementById("ask-this");
    if (askThis) askThis.addEventListener("click", async () => { const question = view.query.trim(); view.tab = "ask"; await render(); await askLumina(question); });
    app.querySelectorAll("[data-folder]").forEach((button) => button.addEventListener("click", () => { view.folder = button.dataset.folder; view.shown = PAGE; void render(); }));
    app.querySelectorAll("[data-open]").forEach((button) => button.addEventListener("click", () => openDetail(button.dataset.open)));
    const more = document.getElementById("more");
    if (more) more.addEventListener("click", () => { view.shown += PAGE; void render(); });
    void paintThumbs(app);
  }

  async function thumbUrl(id) {
    if (thumbUrls.has(id)) return thumbUrls.get(id);
    const stored = await core.getThumb(id);
    if (!stored || !stored.blob) return "";
    const url = URL.createObjectURL(stored.blob);
    thumbUrls.set(id, url);
    return url;
  }

  async function paintThumbs(root) {
    for (const element of root.querySelectorAll("[data-thumb]")) {
      if (element.dataset.painted) continue;
      const url = await thumbUrl(element.dataset.thumb);
      if (!url) continue;
      element.dataset.painted = "1";
      element.style.backgroundImage = `url("${url}")`;
      // En el mosaico, cada portada con su forma real (vertical, cuadrada…), como en mymind.
      if (element.classList.contains("cover")) {
        const probe = new Image();
        probe.onload = () => { const ratio = probe.naturalWidth / probe.naturalHeight; if (ratio) element.style.aspectRatio = String(Math.min(1.9, Math.max(0.56, ratio))); };
        probe.src = url;
      }
    }
  }

  core.onThumb((id) => {
    if (thumbUrls.has(id)) { URL.revokeObjectURL(thumbUrls.get(id)); thumbUrls.delete(id); }
    document.querySelectorAll(`[data-thumb="${CSS.escape(id)}"]`).forEach((element) => { delete element.dataset.painted; });
    void paintThumbs(document);
  });

  // ---------- Ficha ----------

  function openDetail(id) {
    if (!library || !library.items.some((item) => item.id === id)) { toast("Aún no está en la copia de este celular."); return; }
    view.detailId = id;
    history.pushState({ detail: id }, "", `/m/index.html#${encodeURIComponent(id)}`);
    renderDetail();
  }

  function closeDetail() {
    view.detailId = null;
    sheet.hidden = true;
    sheet.innerHTML = "";
    document.body.classList.remove("has-sheet");
  }

  window.addEventListener("popstate", () => { if (view.detailId) { closeDetail(); void render(); } });

  function renderDetail() {
    const item = library && library.items.find((entry) => entry.id === view.detailId);
    if (!item) { closeDetail(); return; }
    const list = (values) => values.length ? `<ul>${values.map((value) => `<li>${escapeHtml(value)}</li>`).join("")}</ul>` : "";
    sheet.innerHTML = `
      <div class="sheet-bar"><button class="icon" id="back" aria-label="Volver">←</button><span class="muted">${escapeHtml(typeLabel(item.type))}</span></div>
      <article class="detail">
        ${item.media === "video" ? `<div id="player"><button class="hero hero-play" data-play data-thumb="${escapeHtml(item.id)}" aria-label="Reproducir"><i>▶</i></button></div>` : item.type === "note" ? "" : item.thumb ? `<span class="hero" data-thumb="${escapeHtml(item.id)}"></span>` : ""}
        <h1 class="${brandClass(item).trim()}">${escapeHtml(item.title)}</h1>
        ${item.media === "audio" ? `<div id="player"><button class="soft" data-play>▶ Escuchar</button></div>` : ""}
        <p class="muted">${escapeHtml(item.author || "")}${item.author ? " · " : ""}Guardado ${escapeHtml(new Date(item.createdAt).toLocaleDateString("es", { day: "numeric", month: "short", year: "numeric" }))}</p>
        ${item.tags.length ? `<div class="tags">${item.tags.map((tag) => `<button class="tag" data-tag="${escapeHtml(tag.name)}">${tag.catalog ? "◆ " : ""}${escapeHtml(tag.name)}</button>`).join("")}</div>` : ""}
        ${item.media === "pdf" || item.url ? `<div class="row">
          ${item.media === "pdf" ? `<button id="open-pdf">Abrir PDF</button>` : ""}
          ${item.url ? `<a class="button${item.media === "pdf" ? " soft" : ""}" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">Abrir original</a>` : ""}
        </div>` : ""}
        <div class="row">
          ${item.type === "note" ? "" : `<button class="soft${item.consumedAt ? " on" : ""}" id="consume">${item.consumedAt ? "✓ Leído" : "Ya leí esto"}</button>`}
          <button class="soft${item.pinned ? " on" : ""}" id="pin">${item.pinned ? "✓ En mente" : "En mente"}</button>
        </div>
        ${item.gist ? `<section><h2>Resumen</h2><p>${escapeHtml(item.gist)}</p>${list(item.points)}</section>${item.why ? `<section><h2>¿Por qué te debería importar?</h2><p>${escapeHtml(item.why)}</p></section>` : ""}` : item.status !== "ready" && item.type !== "note" ? `<section><p class="muted">Aún sin resumen.</p></section>` : ""}
        ${item.takeaways.length ? `<section><h2>Para llevarte</h2>${list(item.takeaways)}</section>` : ""}
        ${item.imageText && !item.gist ? `<section><h2>En la imagen</h2><p>${escapeHtml(item.imageText)}</p></section>` : ""}
        ${item.highlights.length ? `<section><h2>Subrayados</h2>${item.highlights.map((h) => `<blockquote>${escapeHtml(h.quote)}${h.note ? `<small>${escapeHtml(h.note)}</small>` : ""}</blockquote>`).join("")}</section>` : ""}
        ${library.folders.length ? `<section><h2>Espacios</h2><div class="chips wrap">${library.folders.map((folder) => `<button class="chip${item.folderIds.includes(folder.id) ? " active" : ""}" data-add-folder="${escapeHtml(folder.id)}" ${item.folderIds.includes(folder.id) ? "disabled" : ""}><i style="border-color:${escapeHtml(folder.color)}"></i>${escapeHtml(folder.name)}</button>`).join("")}</div></section>` : ""}
        <section><h2>Preguntar sobre esto</h2>
          <form id="ask-item" class="ask-form"><textarea id="item-question" rows="1" placeholder="${connection.state === "online" ? "¿Cuál es la idea principal?" : "Disponible en casa"}" ${connection.state === "online" ? "" : "disabled"}></textarea><button class="send" aria-label="Preguntar" ${connection.state === "online" ? "" : "disabled"}>${ICON.send}</button></form>
          <div id="item-answer"></div>
        </section>
        <section><h2>${item.type === "note" ? "Nota" : "Tus notas"}</h2>
          <textarea id="note" rows="${item.type === "note" ? 10 : 5}" placeholder="Escribe una nota…">${escapeHtml(item.note ? item.note.content : "")}</textarea>
          <div class="row"><button id="save-note" disabled>Guardar nota</button></div>
        </section>
      </article>`;
    sheet.hidden = false;
    sheet.scrollTop = 0;
    document.body.classList.add("has-sheet");
    void paintThumbs(sheet);
    document.getElementById("back").addEventListener("click", () => history.back());
    const playButton = sheet.querySelector("[data-play]");
    if (playButton) playButton.addEventListener("click", async () => {
      playButton.disabled = true;
      playButton.insertAdjacentHTML("afterend", `<p class="muted" data-wait>Pidiéndolo a tu Mac…</p>`);
      const result = await core.play(item.id);
      const player = document.getElementById("player");
      if (view.detailId !== item.id || !player) return;
      if (result.error) { playButton.disabled = false; player.querySelector("[data-wait]").textContent = result.error; return; }
      const media = document.createElement(result.kind === "audio" ? "audio" : "video");
      media.controls = true;
      media.playsInline = true;
      media.className = "player";
      media.src = result.url;
      media.addEventListener("error", () => { const warn = document.createElement("p"); warn.className = "muted"; warn.textContent = "Este celular no pudo reproducirlo."; media.after(warn); }, { once: true });
      player.replaceChildren(media);
      media.play().catch(() => { /* espera a que toques ▶ */ });
    });
    const pdf = document.getElementById("open-pdf");
    if (pdf) pdf.addEventListener("click", async () => {
      pdf.disabled = true;
      // La pestaña se abre ya, con el toque: si se abre después de esperar, Chrome la bloquea.
      const tab = window.open("", "_blank");
      const result = await core.play(item.id);
      pdf.disabled = false;
      if (result.error) { if (tab) tab.close(); toast(result.error); return; }
      if (tab) tab.location.href = result.url; else location.href = result.url;
    });
    const toggle = async (on, off, current, done) => {
      await core.queueOp({ action: current ? off : on, itemId: item.id });
      await loadLocal();
      renderDetail();
      toast(done(!current));
      void pushOps();
    };
    const consume = document.getElementById("consume");
    if (consume) consume.addEventListener("click", () => void toggle("consume", "unconsume", Boolean(item.consumedAt), (on) => on ? "Marcado como leído" : "Marcado como sin leer"));
    document.getElementById("pin").addEventListener("click", () => {
      if (!item.pinned && library.items.filter((entry) => entry.pinned).length >= 6) { toast("«En mente» admite 6. Quita una antes."); return; }
      void toggle("pin", "unpin", item.pinned, (on) => on ? "Añadido a En mente" : "Quitado de En mente");
    });
    const note = document.getElementById("note");
    const save = document.getElementById("save-note");
    note.addEventListener("input", () => { save.disabled = note.value === (item.note ? item.note.content : ""); });
    save.addEventListener("click", async () => {
      await core.queueOp({ action: "note", itemId: item.id, content: note.value, baseUpdatedAt: item.note ? item.note.updatedAt : null });
      await loadLocal();
      save.disabled = true;
      toast(connection.state === "online" ? "Nota guardada" : "Nota guardada aquí · se enviará al volver a casa");
      void pushOps();
    });
    sheet.querySelectorAll("[data-add-folder]").forEach((button) => button.addEventListener("click", async () => {
      await core.queueOp({ action: "folder", itemId: item.id, folderId: button.dataset.addFolder });
      await loadLocal();
      renderDetail();
      toast("Añadido al espacio");
      void pushOps();
    }));
    document.getElementById("ask-item").addEventListener("submit", async (event) => {
      event.preventDefault();
      const field = document.getElementById("item-question");
      const question = field.value.trim();
      if (question.length < 2) return;
      const target = document.getElementById("item-answer");
      target.innerHTML = `<p class="muted">Pensando…</p>`;
      const result = await core.ask(question, item.id);
      target.innerHTML = result.error ? `<p class="error">${escapeHtml(result.error)}</p>` : `<div class="a">${answerHtml(result.content)}</div>`;
    });
    sheet.querySelectorAll("[data-tag]").forEach((button) => button.addEventListener("click", () => {
      view.query = /\s/.test(button.dataset.tag) ? button.dataset.tag : `#${button.dataset.tag}`;
      view.folder = "all";
      view.tab = "search";
      history.back();
    }));
  }

  // Manda los cambios del celular sin esperar a la próxima sincronización.
  async function pushOps() {
    if (connection.state !== "online") return;
    const result = await core.flush();
    if (result.state === "away") { connection = { state: "away" }; setStatus(); }
  }

  // ---------- Preguntar ----------

  // Respuesta legible: párrafos, listas con guion y **negritas**, todo escapado.
  function answerHtml(text) {
    const inline = (line) => escapeHtml(line).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
    let html = "";
    let list = false;
    let paragraph = [];
    const flush = () => { if (paragraph.length) { html += `<p>${paragraph.join("<br>")}</p>`; paragraph = []; } if (list) { html += "</ul>"; list = false; } };
    for (const raw of String(text || "").split("\n")) {
      const line = raw.trim();
      if (!line) { flush(); continue; }
      const heading = line.match(/^#{1,6}\s+(.*)$/);
      if (heading) { flush(); html += `<h4>${inline(heading[1])}</h4>`; continue; }
      const item = line.match(/^(?:[-•*]|\d+[.)])\s+(.*)$/);
      if (item) { if (paragraph.length) { html += `<p>${paragraph.join("<br>")}</p>`; paragraph = []; } if (!list) { html += "<ul>"; list = true; } html += `<li>${inline(item[1])}</li>`; continue; }
      if (list) { html += "</ul>"; list = false; }
      paragraph.push(inline(line));
    }
    flush();
    return html;
  }
  function sourcesHtml(sources) {
    const art = (id) => { const item = library && library.items.find((entry) => entry.id === id); return item && !item.thumb ? `<span class="source-art">${item.type === "note" ? ICON.note : ICON.file}</span>` : `<span class="source-art" data-thumb="${escapeHtml(id)}"></span>`; };
    const card = (source) => `<button class="source-card" data-open="${escapeHtml(source.id)}">${art(source.id)}<span class="source-text">${source.label ? `<em>${escapeHtml(source.label)}</em>` : ""}<strong>${escapeHtml(source.title)}</strong>${source.reason ? `<small>${escapeHtml(source.reason)}</small>` : ""}</span></button>`;
    const best = (sources || []).filter((source) => source.group === "best");
    const more = (sources || []).filter((source) => source.group !== "best");
    return `${best.length ? `<h5>Lo que mejor responde</h5><div class="source-cards">${best.map(card).join("")}</div>` : ""}${more.length ? `<details class="source-more" ${best.length ? "" : "open"}><summary>${best.length ? "También relacionados" : "Fuentes"} · ${more.length}</summary><div class="source-cards">${more.map(card).join("")}</div></details>` : ""}`;
  }
  // La conversación se conserva al cerrar la app, y las últimas preguntas viajan con la nueva para entender «¿y cuál es mejor?».
  let chatLog = [];
  let asking = false;
  async function askLumina(question) {
    if (asking || question.length < 2) return;
    asking = true;
    const history = chatLog.filter((entry) => entry.answer && !entry.answer.error).slice(-3)
      .map((entry) => ({ question: entry.question, answer: entry.answer.content, sources: (entry.answer.sources || []).slice(0, 12).map(({ id, title }) => ({ id, title })) }));
    const entry = { question, answer: null };
    chatLog.push(entry);
    view.draft = "";
    const field = document.getElementById("question");
    // Se guarda el teclado para que se vea la respuesta.
    if (field) { field.value = ""; field.blur(); }
    await render();
    showLastQuestion();
    entry.answer = await core.ask(question, undefined, history);
    asking = false;
    chatLog = chatLog.slice(-12);
    if (connection.state !== "unpaired") await core.setMeta("chat", chatLog.filter((item) => item.answer && !item.answer.error));
    await render();
    showLastQuestion();
  }
  function showLastQuestion() {
    const last = [...app.querySelectorAll(".chat .q")].at(-1);
    if (last && view.tab === "ask" && !view.detailId) window.scrollTo({ top: last.getBoundingClientRect().top + window.scrollY - 16 });
  }
  function askView(queueCount) {
    const online = connection.state === "online";
    const last = chatLog.at(-1);
    const next = !asking && last && last.answer && !last.answer.error ? last.answer.next || [] : [];
    const ideas = chatLog.length ? next : ((library && library.tags) || []).slice(0, 3).map((tag) => `¿Qué tengo sobre ${tag}?`);
    app.innerHTML = `${tabs(queueCount)}
      <div class="title-row"><h1 class="title">Pregunta a tu mente</h1>${chatLog.length && !asking ? `<button class="link" id="new-chat">Nueva</button>` : ""}</div>
      ${connection.state === "away" ? `<div class="card empty">El chat lo responde tu Mac: funciona cuando estás en casa.</div>` : ""}
      <div class="chat">${chatLog.length ? chatLog.map((entry) => `<div class="q">${escapeHtml(entry.question)}</div>${entry.answer ? entry.answer.error ? `<div class="a error">${escapeHtml(entry.answer.error)}</div>` : `<div class="a">${answerHtml(entry.answer.content)}</div>${sourcesHtml(entry.answer.sources)}` : `<div class="a muted">Buscando en tu biblioteca…</div>`}`).join("")
        : `<p class="muted">Te respondo con lo que has guardado y te muestro de dónde sale.</p>`}
        ${ideas.length && online ? `<h5>${chatLog.length ? "Sigue por aquí" : "Para empezar"}</h5><div class="ideas">${ideas.map((idea) => `<button class="tag" data-idea="${escapeHtml(idea)}">${escapeHtml(idea)}</button>`).join("")}</div>` : ""}</div>
      <form id="ask" class="ask-form ask-bar"><textarea id="question" rows="1" placeholder="¿Qué he guardado sobre…?" enterkeyhint="send" aria-label="Tu pregunta">${escapeHtml(view.draft)}</textarea><button class="send" aria-label="Preguntar" ${asking ? "disabled" : ""}>${ICON.send}</button></form>`;
    bindTabs();
    app.querySelectorAll("[data-open]").forEach((button) => button.addEventListener("click", () => openDetail(button.dataset.open)));
    app.querySelectorAll("[data-idea]").forEach((button) => button.addEventListener("click", () => void askLumina(button.dataset.idea)));
    void paintThumbs(app);
    const fresh = document.getElementById("new-chat");
    if (fresh) fresh.addEventListener("click", async () => { chatLog = []; await core.setMeta("chat", null); await render(); });
    const form = document.getElementById("ask");
    const field = document.getElementById("question");
    field.addEventListener("keydown", (event) => { if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); form.requestSubmit(); } });
    form.addEventListener("submit", (event) => { event.preventDefault(); void askLumina(field.value.trim()); });
  }

  // Al guardar: dice la verdad sobre dónde está (en espera o ya en la Mac) y deja elegir espacio y etiquetas.
  function savePanel(batch) {
    document.querySelectorAll(".save-panel").forEach((panel) => panel.remove());
    const folders = library ? library.folders : [];
    const known = (library && library.tags) || [];
    const chosen = new Set();
    const bar = document.createElement("div");
    bar.className = "save-panel";
    bar.setAttribute("role", "dialog");
    bar.setAttribute("aria-label", "Guardado");
    bar.innerHTML = `<div class="save-head"><p class="save-state" role="status">En espera…</p><button class="link" data-done>Listo</button></div>
      <div class="save-x" hidden>
        <small class="muted">Mostrar como</small>
        <div class="chips"><button class="chip active" data-card="image" aria-pressed="true">Imagen</button><button class="chip" data-card="text" aria-pressed="false">Texto</button></div>
        <label class="save-replies"><input type="checkbox"><span>Con comentarios<small class="muted">Los trae Firefox cuando lo abras en tu Mac</small></span></label>
      </div>
      ${folders.length ? `<small class="muted">Espacio</small><div class="chips">${folders.map((folder) => `<button class="chip" data-pick="${escapeHtml(folder.id)}"><i style="border-color:${escapeHtml(folder.color)}"></i>${escapeHtml(folder.name)}</button>`).join("")}</div>` : ""}
      <small class="muted">Etiquetas</small>
      <div class="save-tags"></div>
      <form class="save-tag-form"><input type="text" maxlength="40" placeholder="Buscar o crear etiqueta…" autocomplete="off" autocapitalize="sentences" enterkeyhint="done" aria-label="Etiqueta"><button>Añadir</button></form>`;
    document.body.appendChild(bar);
    const state = bar.querySelector(".save-state");
    const input = bar.querySelector(".save-tag-form input");
    const xOptions = bar.querySelector(".save-x");
    const tagBox = bar.querySelector(".save-tags");
    const paintTags = () => {
      const term = fold(input.value.trim());
      const options = known.filter((name) => !chosen.has(name) && (!term || fold(name).includes(term))).slice(0, 8);
      tagBox.innerHTML = [...chosen].map((name) => `<span class="tag on">✓ ${escapeHtml(name)}</span>`).join("") + options.map((name) => `<button class="tag" data-name="${escapeHtml(name)}">${escapeHtml(name)}</button>`).join("");
    };
    const addTag = async (raw) => {
      const typed = raw.replace(/^#+/, "").trim();
      if (!typed || chosen.size >= 12) return;
      const name = known.find((entry) => fold(entry) === fold(typed)) || typed;
      chosen.add(name);
      input.value = "";
      paintTags();
      await core.organizeBatch(batch, { tags: [name] });
      void pushOps();
    };
    tagBox.addEventListener("click", (event) => { const button = event.target.closest("[data-name]"); if (button) void addTag(button.dataset.name); });
    input.addEventListener("input", paintTags);
    bar.querySelector("form").addEventListener("submit", (event) => { event.preventDefault(); void addTag(input.value); });
    bar.querySelectorAll("[data-pick]").forEach((button) => button.addEventListener("click", async () => {
      button.classList.add("active");
      button.disabled = true;
      await core.organizeBatch(batch, { folderId: button.dataset.pick });
      void pushOps();
    }));
    xOptions.querySelectorAll("[data-card]").forEach((button) => button.addEventListener("click", async () => {
      xOptions.querySelectorAll("[data-card]").forEach((other) => { other.classList.toggle("active", other === button); other.setAttribute("aria-pressed", String(other === button)); });
      await core.organizeBatch(batch, { card: { cardDisplay: button.dataset.card } });
      void pushOps();
    }));
    xOptions.querySelector("input").addEventListener("change", async (event) => {
      await core.organizeBatch(batch, { card: { withReplies: event.target.checked } });
      void pushOps();
    });
    const paintState = async () => {
      if (!bar.isConnected) { clearInterval(timer); return; }
      const now = await core.batchStatus(batch);
      xOptions.hidden = !now.xPost;
      const many = now.sent + now.waiting + now.failed > 1;
      const text = now.failed ? `No se pudo guardar: ${now.error}`
        : now.waiting ? (connection.state === "online" ? (many ? `Enviando a tu Mac… (${now.sent} de ${now.sent + now.waiting})` : "Enviando a tu Mac…") : "En espera · se envía cuando tu Mac esté al alcance")
        : now.sent ? (now.duplicate ? "Ya estaba en tu Mac" : many ? `✓ Los ${now.sent} ya están en tu Mac` : "✓ Ya está en tu Mac")
        : "Se quitó de la bandeja";
      // Solo se toca si cambió: así el lector de pantalla no lo repite cada segundo.
      if (state.textContent !== text) state.textContent = text;
      state.className = `save-state${now.failed ? " error" : !now.waiting && now.sent ? " done" : ""}`;
    };
    const timer = setInterval(() => void paintState(), 1000);
    bar.querySelector("[data-done]").addEventListener("click", async () => {
      if (input.value.trim()) await addTag(input.value);
      clearInterval(timer);
      bar.remove();
    });
    paintTags();
    void paintState();
  }

  // ---------- Bandeja ----------

  let inboxKey = "";
  async function inboxView(queue) {
    const key = JSON.stringify([queue.map((item) => [item.id, item.error || ""]), (await core.list("sent")).length, (await core.list("ops")).length, connection.state, libraryAt]);
    if (key === inboxKey && app.querySelector(".dock [data-tab=inbox].active")) return;
    inboxKey = key;
    // Cada miniatura conserva su misma URL entre refrescos (si se recrea, la imagen parpadea).
    const alive = new Set(queue.map((item) => item.id));
    for (const [id, url] of inboxUrls) if (!alive.has(id)) { URL.revokeObjectURL(url); inboxUrls.delete(id); }
    const sent = (await core.list("sent")).sort((a, b) => b.sentAt - a.sentAt).slice(0, 12);
    const pendingOps = (await core.list("ops")).length;
    const thumb = (item) => {
      if (item.kind === "image" && item.blob) { if (!inboxUrls.has(item.id)) inboxUrls.set(item.id, URL.createObjectURL(item.blob)); const url = inboxUrls.get(item.id); return `<span class="thumb" style="background-image:url('${url}')"></span>`; }
      return `<span class="thumb">${kindIcon(item.kind)}</span>`;
    };
    const label = (item) => item.kind === "file" ? item.name : item.kind === "image" ? (item.title || item.name || "Imagen") : item.kind === "url" ? (item.title || item.url) : item.text;
    app.innerHTML = `${tabs(queue.length)}
      <h1 class="title">Bandeja</h1>
      <section>
        ${queue.length ? `<div class="list">${queue.map((item) => `
          <div class="item">${thumb(item)}<div><strong>${escapeHtml(label(item))}</strong>
            ${item.error ? `<small class="error">${escapeHtml(item.error)}</small>` : `<small>En espera de tu Mac · ${ago(item.createdAt)}</small>`}
            <span class="actions">${item.error ? `<button class="link" data-retry="${item.id}">Reintentar</button>` : ""}<button class="link" data-remove="${item.id}">Quitar</button></span>
          </div></div>`).join("")}</div>
          <div class="row" style="margin-top:12px"><button id="send">Enviar ahora</button></div>`
          : `<div class="card empty">Nada pendiente. Comparte una foto, un enlace, un PDF, un audio o un video y elige <b>LUMINA</b>, o toca <b>+</b>.</div>`}
        ${pendingOps && connection.state !== "online" ? `<p class="muted" style="margin-top:10px">${pendingOps === 1 ? "1 cambio" : `${pendingOps} cambios`} de tu biblioteca se enviarán al volver a casa.</p>` : ""}
      </section>
      ${sent.length ? `<section><h2>Ya está en tu Mac</h2><div class="list">${sent.map((item) => {
        // Con su título e imagen de verdad en cuanto llegan en la copia; antes, lo que se compartió.
        const saved = library && library.items.find((entry) => entry.id === item.luminaId);
        return `<div class="item"${saved ? ` data-open="${escapeHtml(saved.id)}" role="button" tabindex="0"` : ""}><span class="thumb"${saved && saved.thumb ? ` data-thumb="${escapeHtml(saved.id)}"></span>` : `>${kindIcon(item.kind)}</span>`}<div><strong>${escapeHtml(saved ? saved.title : item.label)}</strong><small>${item.duplicate ? "Ya estaba" : "Recibido"} · ${ago(item.sentAt)}</small></div></div>`;
      }).join("")}</div></section>` : ""}
      <section class="muted" style="text-align:center">
        <button class="link" id="unpair">Desvincular este celular</button>
      </section>`;
    bindTabs();
    app.querySelectorAll("[data-open]").forEach((row) => { row.addEventListener("click", () => openDetail(row.dataset.open)); row.addEventListener("keydown", (event) => { if (event.key === "Enter") openDetail(row.dataset.open); }); });
    void paintThumbs(app);
    const sendButton = document.getElementById("send");
    if (sendButton) sendButton.addEventListener("click", () => void sendNow());
    app.querySelectorAll("[data-remove]").forEach((button) => button.addEventListener("click", async () => { await core.remove("queue", Number(button.dataset.remove)); await render(); }));
    app.querySelectorAll("[data-retry]").forEach((button) => button.addEventListener("click", async () => {
      const item = queue.find((entry) => entry.id === Number(button.dataset.retry));
      if (item) await core.put("queue", { ...item, error: "" });
      await sendNow();
    }));
    document.getElementById("unpair").addEventListener("click", async () => {
      if (!window.confirm("¿Desvincular este celular? Se borra la copia de tu biblioteca de este celular; lo que está en la bandeja se conserva.")) return;
      await core.forget();
      library = null;
      libraryAt = 0;
      connection = { state: "unpaired" };
      await render();
    });
  }

  function bindTabs() {
    app.querySelectorAll("[data-tab]").forEach((button) => button.addEventListener("click", async () => {
      const search = button.dataset.tab === "search";
      view.tab = button.dataset.tab;
      // «Biblioteca» muestra todo; la búsqueda vive en «Buscar».
      if (view.tab === "library") { view.query = ""; view.shown = PAGE; }
      window.scrollTo(0, 0);
      await render();
      if (search) { const input = document.getElementById("q"); if (input) input.focus(); }
    }));
    const add = document.getElementById("add");
    if (add) add.addEventListener("click", addSheet);
  }

  // Repintar no debe borrar lo que se está escribiendo ni quitar el teclado.
  async function render() {
    const active = document.activeElement;
    const typing = active && app.contains(active) && (active.id === "q" || active.id === "question") ? { id: active.id, start: active.selectionStart, end: active.selectionEnd } : null;
    const field = document.getElementById("question");
    if (field) view.draft = field.value;
    await paint();
    const again = typing && document.getElementById(typing.id);
    if (again && document.activeElement !== again) { again.focus({ preventScroll: true }); again.setSelectionRange(typing.start, typing.end); }
  }

  async function paint() {
    setStatus();
    if (!window.isSecureContext) {
      app.innerHTML = `<section class="card"><p class="lead">Abre LUMINA con la dirección segura (https).</p><p class="muted">Sin ella, Android no deja instalar la app ni recibir lo que compartes. Mira la guía en Ajustes → Celular, en tu Mac.</p></section>`;
      return;
    }
    if (connection.state === "unpaired") return pairView();
    const queue = (await core.list("queue")).sort((a, b) => a.id - b.id);
    const revoked = connection.state === "revoked" ? `<section class="card"><p class="lead">Este celular ya no está vinculado.</p><p class="muted">Genera un código nuevo en tu Mac para volver a vincularlo. Lo que está en la bandeja se conserva.</p><div class="row" style="margin-top:12px"><button id="repair">Vincular de nuevo</button></div></section>` : "";
    if (view.tab === "inbox") await inboxView(queue);
    else if (view.tab === "ask") askView(queue.length);
    else libraryView(queue.length);
    if (revoked) {
      app.insertAdjacentHTML("afterbegin", revoked);
      document.getElementById("repair").addEventListener("click", async () => { await core.setMeta("token", null); connection = { state: "unpaired" }; await render(); });
    }
    // Con un video sonando o algo a medio escribir, la ficha no se repinta.
    const writing = sheet.contains(document.activeElement) && document.activeElement.tagName === "TEXTAREA";
    if (view.detailId && (sheet.hidden || (!writing && !sheet.querySelector(".player")))) renderDetail();
  }

  async function start() {
    if ("serviceWorker" in navigator && window.isSecureContext) {
      const hadController = Boolean(navigator.serviceWorker.controller);
      // Si llega una versión nueva de la app, se recarga sola una vez para mostrarla.
      navigator.serviceWorker.addEventListener("controllerchange", () => { if (hadController && !start.reloaded) { start.reloaded = true; location.reload(); } });
      try { const registration = await navigator.serviceWorker.register("/m/sw.js", { scope: "/m/" }); void registration.update(); } catch { /* sin modo sin conexión */ }
      navigator.serviceWorker.addEventListener("message", (event) => { if (event.data && event.data.type === "flushed") void render(); });
    }
    const params = new URLSearchParams(location.search);
    const shared = Number(params.get("shared") || "0");
    const batch = params.get("batch") || "";
    if (shared) view.tab = "inbox";
    if (Number(params.get("rejected") || "0")) toast(REJECTED);
    if (location.search || location.hash) history.replaceState(null, "", "/m/index.html");
    await loadLocal();
    chatLog = (await core.getMeta("chat")) || [];
    // Con copia guardada, la biblioteca aparece al instante y luego se actualiza.
    connection = library ? { state: "checking" } : connection;
    if (library || !(await core.getMeta("token"))) await render();
    if (shared && batch) savePanel(batch);
    connection = window.isSecureContext ? await core.ping() : { state: "away" };
    await render();
    if (connection.state === "online" && (await core.list("queue")).length) await sendNow({ quiet: Boolean(shared) });
    await sync();
  }

  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState !== "visible") return;
    connection = await core.ping();
    await render();
    if (connection.state === "online" && (await core.list("queue")).length) await sendNow();
    // Una vez cada 10 minutos basta; la copia cambia poco.
    if (Date.now() - libraryAt > 10 * 60 * 1000) await sync();
  });

  // Si la Mac no se encontró, se vuelve a buscar sola mientras la app está abierta.
  async function reconnect() {
    if (document.visibilityState !== "visible" || connection.state !== "away" || reconnect.busy) return;
    reconnect.busy = true;
    try {
      const found = await core.ping();
      if (found.state === "away" || connection.state !== "away") return;
      connection = found;
      await render();
      if (found.state === "online") { if ((await core.list("queue")).length) await sendNow(); await sync(); }
    } finally { reconnect.busy = false; }
  }
  setInterval(() => void reconnect(), 20000);
  window.addEventListener("online", () => void reconnect());

  void start();
})();
