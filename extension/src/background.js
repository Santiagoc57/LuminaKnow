if (typeof globalThis.LuminaShared === "undefined" && typeof importScripts === "function") importScripts("common.js");

const extensionApi = globalThis.browser || globalThis.chrome;
const DEFAULTS = { serverUrl: "http://localhost:3000", token: "", resurface: true, defaultMode: "process", floatingButtons: true, askNote: false, mutedSites: [], completeX: true };

async function settings() {
  const values = await extensionApi.storage.local.get(DEFAULTS);
  return { ...DEFAULTS, ...values, serverUrl: String(values.serverUrl || DEFAULTS.serverUrl).replace(/\/$/, "") };
}

async function activeTab() {
  const [tab] = await extensionApi.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function collectTabMetadata(tab) {
  if (!tab?.id || !/^https?:/.test(tab.url || "")) throw new Error("Esta página no se puede guardar.");
  try {
    const [result] = await extensionApi.scripting.executeScript({ target: { tabId: tab.id }, func: () => globalThis.LuminaShared?.pageMetadata(document, location) || {
      url: location.href,
      title: document.querySelector('meta[property="og:title"]')?.content || document.title,
      description: document.querySelector('meta[property="og:description"]')?.content || document.querySelector('meta[name="description"]')?.content || "",
      imageUrl: document.querySelector('meta[property="og:image"]')?.content || "",
      author: document.querySelector('meta[name="author"]')?.content || "",
      siteName: document.querySelector('meta[property="og:site_name"]')?.content || location.hostname.replace(/^www\./, ""),
      publishedAt: document.querySelector('meta[property="article:published_time"]')?.content || "",
      keywords: document.querySelector('meta[name="keywords"]')?.content || "",
    } });
    return result?.result || { url: tab.url, title: tab.title || tab.url, description: "", imageUrl: "", author: "", siteName: new URL(tab.url).hostname, publishedAt: "", keywords: "" };
  } catch {
    return { url: tab.url, title: tab.title || tab.url, description: "", imageUrl: "", author: "", siteName: new URL(tab.url).hostname, publishedAt: "", keywords: "" };
  }
}

// Conexión con un clic: la extensión pide permiso y en la ventana de LUMINA aparece «¿Conectar …?».
let connecting = null;
function browserName() { return /Firefox\//.test(navigator.userAgent) ? "Firefox" : /Edg\//.test(navigator.userAgent) ? "Edge" : "Chrome"; }
async function connectWithApproval() {
  if (connecting) return connecting;
  connecting = (async () => {
    const config = await settings();
    const start = await fetch(`${config.serverUrl}/api/extension/connect`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ browser: browserName() }) }).catch(() => null);
    if (!start?.ok) throw new Error("Abre LUMINA en tu Mac y vuelve a intentarlo.");
    const { id, secret } = await start.json();
    await extensionApi.action.setBadgeBackgroundColor({ color: "#e75e3a" }).catch(() => {});
    await extensionApi.action.setBadgeText({ text: "…" }).catch(() => {});
    // Abre LUMINA en una pestaña: ahí sale el aviso «Permitir» aunque la app del Mac esté cerrada.
    const approvalTab = await extensionApi.tabs.create({ url: `${config.serverUrl}/`, active: true }).catch(() => null);
    try {
      for (let i = 0; i < 120; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        const reply = await fetch(`${config.serverUrl}/api/extension/connect?id=${encodeURIComponent(id)}&secret=${encodeURIComponent(secret)}`).then((r) => r.json()).catch(() => ({ status: "pending" }));
        if (reply.status === "approved" && reply.token) { await extensionApi.storage.local.set({ token: reply.token }); if (approvalTab?.id) await extensionApi.tabs.remove(approvalTab.id).catch(() => {}); return reply.token; }
        if (reply.status === "denied") throw new Error("Conexión rechazada en LUMINA.");
        if (reply.status === "expired") break;
      }
      throw new Error("No se aprobó a tiempo. Vuelve a pulsar Guardar y elige «Permitir» en LUMINA.");
    } finally { await extensionApi.action.setBadgeText({ text: "" }).catch(() => {}); }
  })();
  try { return await connecting; } finally { connecting = null; }
}

async function request(path, body, retried = false) {
  const config = await settings();
  if (!config.token) { if (retried) throw new Error("Falta conectar la extensión con LUMINA."); await connectWithApproval(); return request(path, body, true); }
  let response;
  try {
    response = await fetch(`${config.serverUrl}${path}`, { method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${config.token}`, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw offlineError();
  }
  if ([502, 503, 504].includes(response.status)) throw offlineError();
  const payload = await response.json().catch(() => ({}));
  if (response.status === 401 && !retried) { await extensionApi.storage.local.set({ token: "" }); await connectWithApproval(); return request(path, body, true); }
  if (!response.ok) throw new Error(payload.error || "Lúmina no respondió.");
  return payload;
}

function offlineError() {
  const error = new Error("Lúmina no está abierta.");
  error.offline = true;
  return error;
}

// ---- Cola sin conexión ----
// Como en el celular: si Lúmina (el Mac) no responde, lo guardado espera aquí y se envía solo cuando vuelve.
const OFFLINE_NOTICE = "Guardado sin conexión. Se enviará a tu Lúmina en cuanto esté abierta.";
async function pendingSaves() {
  const { pendingSaves: list = [] } = await extensionApi.storage.local.get("pendingSaves");
  return Array.isArray(list) ? list : [];
}
async function writePending(list) {
  await extensionApi.storage.local.set({ pendingSaves: list });
  await showPendingBadge();
}
async function enqueueSave(path, body, title) {
  const entry = { id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, path, body, title: title || "", extras: {}, attempts: 0, at: Date.now() };
  await writePending([...(await pendingSaves()), entry]);
  return entry.id;
}
async function updatePending(id, extras) {
  const list = await pendingSaves();
  await writePending(list.map((entry) => entry.id === id ? { ...entry, extras: { ...entry.extras, ...extras } } : entry));
}
// Envía a Lúmina o, si no está, lo deja en la cola.
async function sendOrQueue(path, body, title) {
  try {
    return await request(path, body);
  } catch (error) {
    if (!error?.offline) throw error;
    const queueId = await enqueueSave(path, body, title);
    return { queued: true, queueId, title, tags: [], notice: OFFLINE_NOTICE };
  }
}
let flushing = false;
let lastFlush = 0;
async function flushPending(force = false) {
  if (flushing || (!force && Date.now() - lastFlush < 30_000)) return;
  if (!(await pendingSaves()).length) return;
  flushing = true;
  lastFlush = Date.now();
  try {
    const config = await settings();
    if (!config.token) return;
    const ping = await fetch(`${config.serverUrl}/api/extension/ping`, { headers: { Authorization: `Bearer ${config.token}` } }).catch(() => null);
    if (!ping?.ok) return;
    for (const entry of await pendingSaves()) {
      try {
        const result = await request(entry.path, entry.body);
        const { title, shot, boardId, note } = entry.extras || {};
        if (result?.id) {
          if (title) await request("/api/extension/update", { id: result.id, title }).catch(() => {});
          if (shot) await request("/api/extension/cover", { id: result.id, imageBase64: shot, onlyIfMissing: Boolean(result.duplicate) }).catch(() => {});
          if (boardId) await collect(result.id, boardId).catch(() => {});
          if (note) await request("/api/extension/note", { id: result.id, note }).catch(() => {});
        }
        await writePending((await pendingSaves()).filter((item) => item.id !== entry.id));
      } catch (error) {
        if (error?.offline) break;
        // Algo que Lúmina rechaza (p. ej. un enlace roto): se reintenta unas veces y luego se descarta.
        const list = await pendingSaves();
        await writePending(list.flatMap((item) => item.id !== entry.id ? [item] : item.attempts >= 4 ? [] : [{ ...item, attempts: item.attempts + 1 }]));
      }
    }
  } finally {
    flushing = false;
    await showPendingBadge();
  }
}
async function showPendingBadge() {
  const count = (await pendingSaves()).length;
  await extensionApi.action.setBadgeBackgroundColor({ color: "#8a857c" });
  await extensionApi.action.setBadgeText({ text: count ? String(count) : "" });
  await extensionApi.action.setTitle({ title: count ? `Guardar en Lúmina · ${count} ${count === 1 ? "guardado espera" : "guardados esperan"} a que Lúmina esté abierta` : "Guardar en Lúmina" });
}

async function showSaved() {
  await extensionApi.action.setBadgeBackgroundColor({ color: "#e75e3a" });
  await extensionApi.action.setBadgeText({ text: "✓" });
  setTimeout(() => void showPendingBadge(), 1800);
}

async function showFailure() {
  await extensionApi.action.setBadgeBackgroundColor({ color: "#b23a1d" });
  await extensionApi.action.setBadgeText({ text: "!" });
  setTimeout(() => void showPendingBadge(), 4000);
}

function quietly(task) {
  task.catch(() => showFailure());
}

// Reddit y X se leen desde la pestaña abierta; el resto de páginas se envían con sus metadatos.
async function readStructured(tab) {
  if (!tab?.id) return null;
  try {
    const [result] = await extensionApi.scripting.executeScript({ target: { tabId: tab.id }, func: () => globalThis.LuminaPage?.readStructuredPage(document) || null });
    return result?.result || null;
  } catch {
    return null;
  }
}

async function remember(result, title) {
  await extensionApi.storage.local.set({ lastCapture: { ...result, title, at: Date.now() } });
  await showSaved();
}

// X corta los posts largos en la lista («Mostrar más») y su API pública también. Para guardarlos completos se abre
// la página del post en una pestaña de fondo (con tu sesión, sin servicios de terceros), se lee y se cierra.
async function completeTruncatedTweet(data) {
  const first = data?.items?.[0];
  if (!first?.truncated || !/^https:\/\/(x|twitter)\.com\//.test(first.url || "")) return data;
  let tab = null;
  try {
    tab = await extensionApi.tabs.create({ url: first.url, active: false });
    for (let attempt = 0; attempt < 24; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const page = await readStructured(tab);
      const full = page?.items?.find((item) => item.externalId === first.externalId);
      if (full?.text && full.text.length > first.text.length) {
        const items = [{ ...first, text: full.text, truncated: false }, ...data.items.slice(1)];
        const firstLine = full.text.split("\n").find(Boolean) || data.title;
        return { ...data, items, title: firstLine.length > 110 ? `${firstLine.slice(0, 107).trim()}…` : firstLine, description: items.map((item) => item.text).join("\n\n").slice(0, 3_000) };
      }
    }
  } catch { /* sin pestaña: se guarda lo que se pudo leer */ }
  finally { if (tab?.id) extensionApi.tabs.remove(tab.id).catch(() => {}); }
  return data;
}

// ---- Posts de X enviados desde el celular ----
// Llegan como un simple enlace, con el texto cortado. Lúmina dice cuáles son y aquí se abren de fondo, de uno en uno,
// con tu sesión: se leen y se cierran. Pocos por ronda, para no cargar a X.
let completingX = false;
async function completePhonePosts() {
  if (completingX) return;
  completingX = true;
  try {
    const config = await settings();
    if (!config.token || !config.completeX) return;
    // Nunca dos rondas seguidas: se descansa entre una y otra aunque cambies mucho de pestaña.
    const { lastXRound = 0 } = await extensionApi.storage.local.get("lastXRound");
    if (Date.now() - lastXRound < X_REST - 5_000) return;
    // Sin request(): si Lúmina está cerrada no hay que avisar de nada ni pedir que se conecte.
    const headers = { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" };
    const response = await fetch(`${config.serverUrl}/api/extension/x-complete?replies=1`, { headers });
    if (!response.ok) return;
    const { posts = [] } = await response.json();
    if (!posts.length) return;
    await extensionApi.storage.local.set({ lastXRound: Date.now() });
    extensionApi.alarms.create("lumina-x-rest", { delayInMinutes: 3 });
    for (const post of posts) {
      if (!/^https:\/\/(x|twitter)\.com\//.test(post.url)) continue;
      const items = await readXPostInBackground(post.url, { replies: Boolean(post.replies) });
      if (!items) return; // no hay ventana donde abrirlo: otra vez será
      // Partes del hilo que siguen cortadas: el texto entero solo está en su propia página.
      for (const part of items.slice(1).filter((item) => !item.depth && item.truncated && /^https:\/\/(x|twitter)\.com\//.test(item.url)).slice(0, 8)) {
        const whole = (await readXPostInBackground(part.url, { alone: true }))?.[0];
        if (whole?.externalId === part.externalId && whole.text.length >= part.text.length) part.text = whole.text;
      }
      for (const item of items) item.text = item.text.replace(/\s*(mostrar más|show more|ver más)$/i, "");
      await fetch(`${config.serverUrl}/api/extension/x-complete`, { method: "POST", headers, body: JSON.stringify({ id: post.id, items, withReplies: Boolean(post.replies) }) });
    }
  } catch { /* Lúmina cerrada o sin conexión */ }
  finally { completingX = false; }
}

async function readXPostInBackground(url, { alone = false, replies = false } = {}) {
  const id = (url.match(/status\/(\d+)/) || [])[1];
  let tab = null;
  try { tab = await extensionApi.tabs.create({ url, active: false }); } catch { return null; }
  try {
    await extensionApi.tabs.update(tab.id, { muted: true }).catch(() => {});
    for (let attempt = 0; attempt < 40; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const page = await readStructured(tab);
      const post = page?.items?.find((item) => item.externalId === id);
      if (!post || !(post.text || post.previewUrl)) continue;
      if (alone) return [post];
      // Las respuestas tardan un poco más, y ahí sigue el hilo. Si no hay ninguna, se sigue a los ocho segundos.
      for (let wait = 0; wait < 16; wait += 1) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        const [count] = await extensionApi.scripting.executeScript({ target: { tabId: tab.id }, func: () => globalThis.LuminaPage.tweetArticles(document).length });
        if (count?.result > 1) break;
      }
      await new Promise((resolve) => setTimeout(resolve, 1200));
      const [read] = await extensionApi.scripting.executeScript({ target: { tabId: tab.id }, args: [replies], func: async (withReplies) => {
        // Bajar por los comentarios puede pasar del medio minuto: se avisa a la extensión para que no se duerma a mitad.
        const awake = setInterval(() => { (globalThis.browser ?? chrome).runtime.sendMessage({ type: "LUMINA_AWAKE" }).catch(() => {}); }, 8_000);
        try { return await globalThis.LuminaPage.collectXConversation(document, withReplies ? { expand: true } : { threadOnly: true, steps: 8 }); }
        finally { clearInterval(awake); }
      } });
      return read?.result?.items || page.items.slice(0, 1);
    }
    return [];
  } catch { return []; }
  finally { extensionApi.tabs.remove(tab.id).catch(() => {}); }
}

// Sin reloj: se mira al abrir el navegador, al volver a él y al cambiar de pestaña. Preguntar a Lúmina no toca X.
// Solo si quedaron posts por completar se sigue solo tres minutos después, hasta terminar.
const X_REST = 3 * 60_000;
let lastXCheck = 0;
function checkPhonePosts() {
  if (Date.now() - lastXCheck < 15_000) return;
  lastXCheck = Date.now();
  void completePhonePosts();
}
void extensionApi.alarms.clear("lumina-complete-x"); // el reloj de versiones anteriores
extensionApi.alarms.onAlarm.addListener((alarm) => { if (alarm.name === "lumina-x-rest") void completePhonePosts(); });
extensionApi.runtime.onStartup?.addListener(checkPhonePosts);
extensionApi.runtime.onInstalled.addListener(checkPhonePosts);
extensionApi.tabs.onActivated.addListener(checkPhonePosts);
extensionApi.windows?.onFocusChanged.addListener((windowId) => { if (windowId !== extensionApi.windows.WINDOW_ID_NONE) checkPhonePosts(); });

async function captureStructured(data, options = {}) {
  data = await completeTruncatedTweet(data);
  const config = await settings();
  const tags = options.tags || globalThis.LuminaShared.proposeTags({ url: data.url, title: data.parentTitle || data.title, description: data.description });
  const analyze = options.mode ? options.mode === "process" : config.defaultMode !== "save";
  const result = await sendOrQueue("/api/extension/structured", { ...data, tagCatalogKeys: tags.map((tag) => tag.key), analyze, clip: options.clip || "" }, data.title);
  if (result.queued) { await showPendingBadge(); return result; }
  await remember(result, data.title);
  // El aviso muestra las etiquetas reales de LUMINA (las propuestas locales son solo una pista para el servidor).
  return { ...result, title: data.title, tags: result.tags || [], askNote: config.askNote };
}

async function capture(metadata, mode, options = {}) {
  const config = await settings();
  const tags = options.tags || globalThis.LuminaShared.proposeTags(metadata);
  const result = await sendOrQueue("/api/extension/capture", { ...metadata, tagCatalogKeys: tags.map((tag) => tag.key), mode: mode || config.defaultMode, clip: options.clip || "" }, metadata.title);
  if (result.queued) { await showPendingBadge(); return result; }
  await remember(result, metadata.title);
  return { ...result, title: metadata.title, tags: result.tags || [], askNote: config.askNote };
}

async function captureTab(tab, options = {}) {
  const structured = await readStructured(tab);
  if (structured?.items?.length) return captureStructured(structured, options);
  return capture(await collectTabMetadata(tab), options.mode, options);
}

// Carpetas para el selector: las portadas que viven en Lúmina se piden con la dirección completa.
async function boardsForPicker() {
  const config = await settings();
  // Nunca espera la conexión: sin código válido, la lista llega vacía y la ventanita muestra el aviso de conectar.
  if (!config.token) return { boards: [], recentIds: [] };
  const result = await request("/api/extension/boards", undefined, true).catch(() => ({ boards: [] }));
  const { boardUses = {} } = await extensionApi.storage.local.get("boardUses");
  const boards = (result.boards || []).map((board) => ({ ...board, cover: board.cover && board.cover.startsWith("/") ? `${config.serverUrl}${board.cover}` : board.cover || "" }));
  const recentIds = Object.entries(boardUses).sort((a, b) => b[1] - a[1]).map(([id]) => id).filter((id) => boards.some((board) => board.id === id));
  return { boards, recentIds };
}

async function collect(id, collectionId) {
  const result = await request("/api/extension/collect", { id, collectionId });
  const { boardUses = {} } = await extensionApi.storage.local.get("boardUses");
  await extensionApi.storage.local.set({ boardUses: { ...boardUses, [collectionId]: Date.now() } });
  return result;
}

async function intoBoard(task, boardId) {
  const result = await task;
  // En la cola: el espacio elegido viaja con lo guardado.
  if (boardId && result?.queued) { await updatePending(result.queueId, { boardId }); return result; }
  if (!boardId || !result?.id) return result;
  const outcome = await collect(result.id, boardId);
  return { ...result, board: outcome.board };
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

// La imagen se descarga desde Firefox (con su caché y sesión); si no se puede, Lúmina la pide por su cuenta.
async function saveImage(srcUrl, pageUrl, title) {
  const config = await settings();
  let bytesBase64 = "";
  try {
    const response = await fetch(srcUrl, { credentials: "include" });
    if (response.ok) {
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength <= 20 * 1024 * 1024) bytesBase64 = toBase64(buffer);
    }
  } catch { /* se intenta desde el servidor */ }
  if (!bytesBase64 && !/^https?:/.test(srcUrl)) throw new Error("No se pudo leer esa imagen.");
  // Sin Lúmina abierta, la imagen (ya descargada aquí) espera en la cola y se envía sola cuando vuelva.
  const result = await sendOrQueue("/api/extension/image", { srcUrl: /^https?:/.test(srcUrl) ? srcUrl : "", bytesBase64, pageUrl, title }, title || "Imagen");
  if (result.queued) { await showPendingBadge(); return result; }
  await remember(result, title || "Imagen");
  return { ...result, title: title || "Imagen", tags: [], askNote: config.askNote };
}

// Carrusel: cada foto se descarga desde Firefox y se envía junta para crear una sola tarjeta.
async function saveGallery(message) {
  const config = await settings();
  const images = [];
  for (const url of message.urls || []) {
    try {
      const response = await fetch(url, { credentials: "include" });
      if (!response.ok) continue;
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength <= 20 * 1024 * 1024) images.push(toBase64(buffer));
    } catch { /* una foto que no se pudo leer no frena las demás */ }
  }
  if (!images.length) throw new Error("No se pudieron leer las fotos de la galería.");
  const result = await sendOrQueue("/api/extension/gallery", { images, pageUrl: message.pageUrl, title: message.title, author: message.author }, message.title || "Galería");
  if (result.queued) { await showPendingBadge(); return result; }
  await remember(result, message.title || "Galería");
  return { ...result, tags: [], askNote: config.askNote };
}

function linkMetadata(url, title) {
  return { url, title: title || url, description: "", imageUrl: "", author: "", siteName: new URL(url).hostname.replace(/^www\./, ""), publishedAt: "", keywords: "" };
}

// Tras guardar desde el menú, un atajo o un botón, la página muestra la confirmación (y la nota si así lo pides).
function report(tab, task) {
  task.then((result) => {
    if (tab?.id) extensionApi.tabs.sendMessage(tab.id, { type: "LUMINA_TOAST", result }).catch?.(() => {});
  }).catch((error) => {
    showFailure();
    if (tab?.id) extensionApi.tabs.sendMessage(tab.id, { type: "LUMINA_TOAST", result: { error: error instanceof Error ? error.message : "No se pudo guardar." } }).catch?.(() => {});
  });
}

async function resurface(metadata) {
  const config = await settings();
  if (!config.token || !config.resurface) { await extensionApi.action.setBadgeText({ text: "" }); return { items: [] }; }
  const site = new URL(metadata.url).hostname.replace(/^www\./, "");
  if (config.mutedSites.includes(site)) return { items: [] };
  const result = await request("/api/extension/resurface", { url: metadata.url, title: String(metadata.title || "").slice(0, 240), description: String(metadata.description || "").slice(0, 2_000) });
  await extensionApi.storage.local.set({ lastRelated: { url: metadata.url, items: result.items || [], at: Date.now() } });
  await extensionApi.action.setBadgeBackgroundColor({ color: "#6f7f55" });
  await extensionApi.action.setBadgeText({ text: result.items?.length ? String(result.items.length) : "" });
  return result;
}

// ---- Captura de la página como portada (como mymind) ----
// En redes y videos se mantiene la imagen de la publicación; en el resto de webs, una foto de lo que estás viendo.
const NO_SCREENSHOT = /(^|\.)(x\.com|twitter\.com|reddit\.com|youtube\.com|youtu\.be|instagram\.com|facebook\.com|tiktok\.com|vimeo\.com)$/;
async function pageScreenshot(tab) {
  try {
    if (!tab?.active || !/^https?:/.test(tab.url || "")) return "";
    if (NO_SCREENSHOT.test(new URL(tab.url).hostname.replace(/^www\./, ""))) return "";
    return await extensionApi.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 82 });
  } catch { return ""; }
}
async function attachScreenshot(result, shot) {
  if (!shot || !result?.id) return;
  // Si ya estaba guardada con su captura, no se cambia.
  try { await request("/api/extension/cover", { id: result.id, imageBase64: shot, onlyIfMissing: Boolean(result.duplicate) }); } catch { /* la portada es un extra */ }
}
async function captureTabWithShot(tab, options = {}) {
  const shot = await pageScreenshot(tab);
  const result = await captureTab(tab, options);
  await attachScreenshot(result, shot);
  return result;
}

// ---- Diálogo de guardado centrado (lo dibuja content.js) ----
async function openDialog(tab) {
  try {
    await extensionApi.tabs.sendMessage(tab.id, { type: "LUMINA_OPEN_DIALOG" });
  } catch {
    // Páginas donde la extensión no puede dibujar (ajustes del navegador, tiendas…): el panel clásico.
    await extensionApi.action.setPopup({ tabId: tab.id, popup: "popup.html" });
    try { await extensionApi.action.openPopup(); } catch { /* el usuario puede volver a pulsar el icono */ }
  }
}
extensionApi.action.onClicked.addListener((tab) => { if (tab?.id) void openDialog(tab); });
// El panel clásico de respaldo solo vale para esa página: al navegar, el icono vuelve a abrir el diálogo.
extensionApi.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === "loading") extensionApi.action.setPopup({ tabId, popup: "" }).catch?.(() => {});
  // Al navegar se revisa (como mucho cada 30 s) si Lúmina ya volvió para enviar lo pendiente.
  if (change.status === "complete") void flushPending();
});
extensionApi.runtime.onStartup?.addListener(() => void flushPending(true));
void flushPending(true);

async function dialogContext(tab, pageText, item) {
  const config = await settings();
  if (!config.token) return { connected: false };
  // Código vencido o revocado: se borra y la ventanita ofrece conectarse con un clic.
  const ping = await fetch(`${config.serverUrl}/api/extension/ping`, { headers: { Authorization: `Bearer ${config.token}` } }).catch(() => null);
  if (ping?.status === 401) { await extensionApi.storage.local.set({ token: "" }); return { connected: false }; }
  // Lúmina cerrada: el diálogo deja guardar igual (va a la cola) con lo que se lee de la página.
  if (!ping || [502, 503, 504].includes(ping.status)) {
    if (item?.url) return { connected: true, offline: true, metadata: { url: item.url, title: item.title, description: "", imageUrl: item.imageUrl || "", siteName: item.siteName || "", author: item.author || "" } };
    const metadata = await collectTabMetadata(tab);
    const structured = await readStructured(tab);
    if (structured?.title) metadata.title = structured.title;
    return { connected: true, offline: true, metadata };
  }
  void flushPending(true);
  // Abierto desde un botón (un tweet, un video, una imagen): se sugiere para ese elemento, no para la página.
  if (item?.url) {
    const metadata = { url: item.url, title: item.title, description: "", imageUrl: item.imageUrl || "", siteName: item.siteName || "", author: item.author || "" };
    const suggestion = await request("/api/extension/suggest", { url: item.url, title: item.title, description: "", author: item.author || "", text: (item.text || "").slice(0, 5000) });
    return { connected: true, metadata, serverUrl: config.serverUrl, defaultMode: config.defaultMode, ...suggestion };
  }
  const metadata = await collectTabMetadata(tab);
  const structured = await readStructured(tab);
  // En X y Reddit, el texto de la publicación (más fiable que los metadatos de la página).
  const text = structured?.items?.length ? structured.items.map((item) => item.text).join("\n\n") : pageText || "";
  if (structured?.title) metadata.title = structured.title;
  const suggestion = await request("/api/extension/suggest", { url: structured?.url || metadata.url, title: metadata.title, description: metadata.description || "", author: structured?.channel || metadata.author || "", text: text.slice(0, 5000) });
  return { connected: true, metadata, serverUrl: config.serverUrl, defaultMode: config.defaultMode, ...suggestion };
}

async function dialogSave(tab, message) {
  const tags = (message.tagKeys || []).slice(0, 5).map((key) => ({ key }));
  const mode = message.analyze ? "process" : "save";
  const payload = message.payload;
  if (payload?.type) {
    let result;
    if (payload.type === "LUMINA_SAVE_STRUCTURED") result = await captureStructured(message.cardDisplay ? { ...payload.data, cardDisplay: message.cardDisplay } : payload.data, { mode, tags });
    else if (payload.type === "LUMINA_SAVE_LINK") result = await capture(linkMetadata(payload.url, payload.title), mode, { tags });
    else if (payload.type === "LUMINA_SAVE_IMAGE") result = await saveImage(payload.srcUrl, payload.pageUrl, payload.title);
    else throw new Error("No se reconoce qué guardar.");
    return finishDialogSave(result, message);
  }
  // La captura se toma primero (el diálogo ya se escondió) y se adjunta al guardar.
  const shot = await pageScreenshot(tab);
  let result = await captureTab(tab, { mode, tags });
  if (result?.queued) return finishDialogSave(result, { ...message, shot });
  await attachScreenshot(result, shot);
  return finishDialogSave(result, message);
}

async function finishDialogSave(result, message) {
  // En la cola: el título, el espacio y la nota viajan con lo guardado.
  if (result?.queued) {
    await updatePending(result.queueId, { title: message.title || "", boardId: message.boardId || "", note: message.note || "", ...(message.shot ? { shot: message.shot } : {}) });
    return result;
  }
  // Título escrito por ti en el diálogo: se respeta (la IA no lo cambia al analizar).
  if (message.title && result?.id) await request("/api/extension/update", { id: result.id, title: message.title });
  if (message.boardId && result?.id) result = await intoBoard(Promise.resolve(result), message.boardId);
  if (message.note && result?.id) await request("/api/extension/note", { id: result.id, note: message.note });
  return result;
}

async function captureCurrent(mode) {
  return captureTab(await activeTab(), { mode });
}

extensionApi.runtime.onInstalled.addListener(() => {
  extensionApi.contextMenus.removeAll().then?.(() => {
    extensionApi.contextMenus.create({ id: "lumina-save-page", title: "Guardar en Lúmina", contexts: ["page"] });
    extensionApi.contextMenus.create({ id: "lumina-save-link", title: "Guardar enlace en Lúmina", contexts: ["link"] });
    extensionApi.contextMenus.create({ id: "lumina-save-clip", title: "Guardar recorte en Lúmina", contexts: ["selection"] });
    extensionApi.contextMenus.create({ id: "lumina-save-image", title: "Guardar imagen en Lúmina", contexts: ["image"] });
  });
});

extensionApi.commands.onCommand.addListener(async (command) => {
  if (command !== "save-current") return;
  const tab = await activeTab();
  report(tab, captureTabWithShot(tab));
});

extensionApi.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "lumina-save-link" && info.linkUrl) return report(tab, capture(linkMetadata(info.linkUrl, info.linkText), undefined));
  if (info.menuItemId === "lumina-save-image" && info.srcUrl) return report(tab, saveImage(info.srcUrl, info.pageUrl || "", tab?.title || ""));
  // Recorte: el aviso pide una nota al momento («¿Por qué guardas este recorte?»).
  if (info.menuItemId === "lumina-save-clip" && tab) return report(tab, captureTab(tab, { clip: info.selectionText || "" }).then((result) => ({ ...result, askNote: true, clip: info.selectionText || "" })));
  if (tab) report(tab, captureTabWithShot(tab));
});

extensionApi.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    if (message.type === "LUMINA_GET_CONTEXT") {
      const metadata = await collectTabMetadata(await activeTab());
      const tags = globalThis.LuminaShared.proposeTags(metadata);
      const config = await settings();
      const related = await extensionApi.storage.local.get("lastRelated");
      return { metadata, tags, config: { serverUrl: config.serverUrl, connected: Boolean(config.token), defaultMode: config.defaultMode, askNote: config.askNote }, related: related.lastRelated?.url === metadata.url ? related.lastRelated.items || [] : [] };
    }
    if (message.type === "LUMINA_CAPTURE") return captureTab(await activeTab(), { mode: message.mode, tags: message.tags });
    if (message.type === "LUMINA_SAVE_STRUCTURED") return intoBoard(captureStructured(message.data, typeof message.analyze === "boolean" ? { mode: message.analyze ? "process" : "save" } : {}), message.boardId);
    if (message.type === "LUMINA_SAVE_IMAGE") return intoBoard(saveImage(message.srcUrl, message.pageUrl, message.title), message.boardId);
    if (message.type === "LUMINA_SAVE_LINK") return intoBoard(capture(linkMetadata(message.url, message.title), undefined), message.boardId);
    if (message.type === "LUMINA_SAVE_PAGE") return intoBoard(captureTab(sender.tab), message.boardId);
    if (message.type === "LUMINA_SAVE_GALLERY") return intoBoard(saveGallery(message), message.boardId);
    if (message.type === "LUMINA_BOARDS") return boardsForPicker();
    if (message.type === "LUMINA_CREATE_BOARD") return request("/api/extension/boards", { name: message.name });
    if (message.type === "LUMINA_COLLECT") return collect(message.id, message.collectionId);
    if (message.type === "LUMINA_PAGE_HIGHLIGHTS") { const config = await settings(); if (!config.token) return { quotes: [] }; return request(`/api/extension/highlights?url=${encodeURIComponent(message.url)}`); }
    if (message.type === "LUMINA_CLIP_NOTE") return request("/api/extension/clip-note", { id: message.id, quote: message.quote, note: message.note });
    if (message.type === "LUMINA_CONNECT") return connectWithApproval().then(() => ({ ok: true }), (error) => ({ error: error.message }));
    if (message.type === "LUMINA_DIALOG_CONTEXT") return dialogContext(sender.tab, message.pageText, message.item);
    if (message.type === "LUMINA_DIALOG_SAVE") return dialogSave(sender.tab, message);
    if (message.type === "LUMINA_DIALOG_EXTRA") {
      if (message.boardId) await collect(message.id, message.boardId);
      if (message.note) await request("/api/extension/note", { id: message.id, note: message.note });
      if (message.title || message.tagKeys?.length) await request("/api/extension/update", { id: message.id, title: message.title || undefined, tagKeys: message.tagKeys || [] });
      return { ok: true };
    }
    if (message.type === "LUMINA_IS_LUMINA") { const config = await settings(); try { return { lumina: new URL(config.serverUrl).origin === message.origin }; } catch { return { lumina: false }; } }
    if (message.type === "LUMINA_ARCHIVE") return request("/api/extension/update", { id: message.id, archive: true });
    if (message.type === "LUMINA_PROPOSE_TITLE") return request("/api/extension/title", { id: message.id || undefined, url: message.url, title: message.title || "", text: String(message.text || "").slice(0, 6_000), author: message.author || "" });
    if (message.type === "LUMINA_ITEM") return request(`/api/extension/item?id=${encodeURIComponent(message.id)}`);
    if (message.type === "LUMINA_ADD_NOTE") return request("/api/extension/note", { id: message.id, note: message.note });
    if (message.type === "LUMINA_OPEN") { const config = await settings(); await extensionApi.tabs.create({ url: `${config.serverUrl}${message.path || "/"}` }); return { ok: true }; }
    if (message.type === "LUMINA_PAGE_CONTEXT") return resurface(message.metadata);
    if (message.type === "LUMINA_MUTE_SITE") {
      const { mutedSites } = await settings();
      await extensionApi.storage.local.set({ mutedSites: [...new Set([...mutedSites, String(message.host)])] });
      return { ok: true };
    }
    return { ok: false };
  })().then(sendResponse).catch((error) => sendResponse({ error: error instanceof Error ? error.message : "No se pudo completar la acción." }));
  return true;
});
