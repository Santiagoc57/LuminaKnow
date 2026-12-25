/* Lógica compartida entre la página y el service worker de LUMINA en el celular.
   Lo compartido se guarda primero aquí, en el celular (IndexedDB), y se envía a la Mac cuando está al alcance. */
(function (scope) {
  const DB_NAME = "lumina-mobile";
  let dbPromise = null;

  function db() {
    if (!dbPromise) dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 2);
      request.onupgradeneeded = () => {
        const database = request.result;
        const has = (name) => database.objectStoreNames.contains(name);
        if (!has("queue")) database.createObjectStore("queue", { keyPath: "id", autoIncrement: true });
        if (!has("sent")) database.createObjectStore("sent", { keyPath: "id", autoIncrement: true });
        if (!has("meta")) database.createObjectStore("meta");
        // Copia de la biblioteca para leer sin conexión, sus miniaturas y los cambios hechos fuera de casa.
        if (!has("thumbs")) database.createObjectStore("thumbs");
        if (!has("ops")) database.createObjectStore("ops", { keyPath: "id", autoIncrement: true });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return dbPromise;
  }

  async function run(store, mode, action) {
    const database = await db();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(store, mode);
      const result = action(transaction.objectStore(store));
      transaction.oncomplete = () => resolve(result && "result" in result ? result.result : undefined);
      transaction.onerror = () => reject(transaction.error);
    });
  }

  const getMeta = (key) => run("meta", "readonly", (store) => store.get(key));
  const setMeta = (key, value) => run("meta", "readwrite", (store) => value === null || value === undefined ? store.delete(key) : store.put(value, key));
  const list = (store) => run(store, "readonly", (objects) => objects.getAll());
  const remove = (store, id) => run(store, "readwrite", (objects) => objects.delete(id));
  const put = (store, value) => run(store, "readwrite", (objects) => objects.put(value));
  const add = (store, value) => run(store, "readwrite", (objects) => objects.add(value));
  const getOne = (store, key) => run(store, "readonly", (objects) => objects.get(key));
  const putKey = (store, key, value) => run(store, "readwrite", (objects) => objects.put(value, key));
  const keys = (store) => run(store, "readonly", (objects) => objects.getAllKeys());
  const clear = (store) => run(store, "readwrite", (objects) => objects.clear());

  function firstUrl(text) {
    const match = String(text || "").match(/https?:\/\/[^\s<>"']+/i);
    return match ? match[0].replace(/[),.;!?]+$/, "") : "";
  }

  const isXPost = (link) => /^https?:\/\/([\w-]+\.)*(x|twitter)\.com\/[^?#]*\/status\/\d+/i.test(link || "");

  const FILE_TYPES = /\.(pdf|m4a|mp3|wav|aac|flac|ogg|oga|opus|webm|weba|mp4|m4v|mov)$/i;
  const MAX_FILE = 300 * 1024 * 1024;
  const acceptsFile = (file) => file.type === "application/pdf" || /^(audio|video)\//.test(file.type) || FILE_TYPES.test(file.name || "");

  // Convierte lo que llega por «Compartir» en elementos de la bandeja: cada archivo por separado, o un enlace, o una nota.
  // Todo lo de una misma vez lleva la misma marca («batch»), para ponerle carpeta y etiquetas y saber si ya llegó.
  async function enqueueShare({ title = "", text = "", url = "", files = [] }) {
    const now = Date.now();
    const batch = `${now}-${Math.random().toString(36).slice(2, 8)}`;
    let count = 0;
    let rejected = 0;
    for (const file of files) {
      if (!file || typeof file === "string" || !file.size) continue;
      const isImage = /^image\//.test(file.type);
      if (!isImage && (!acceptsFile(file) || file.size > MAX_FILE)) { rejected += 1; continue; }
      await add("queue", { batch, kind: isImage ? "image" : "file", blob: file, name: file.name || (isImage ? "imagen" : "archivo"), type: file.type, title: (title || "").slice(0, 200), createdAt: now, attempts: 0, error: "" });
      count += 1;
    }
    if (!count && !rejected) {
      const link = url || firstUrl(text) || firstUrl(title);
      if (link) {
        const clean = String(text || "").replace(link, "").trim();
        await add("queue", { batch, kind: "url", url: link, title: (title || "").slice(0, 240), text: clean.slice(0, 2000), createdAt: now, attempts: 0, error: "" });
        count = 1;
      } else if ((text || title).trim()) {
        await add("queue", { batch, kind: "text", text: [title, text].filter(Boolean).join("\n\n").trim(), createdAt: now, attempts: 0, error: "" });
        count = 1;
      }
    }
    return { count, batch, rejected };
  }

  // Los archivos van tal cual, sin convertirlos: un video no cabría en un mensaje de texto.
  async function sendFile(token, item) {
    const minutes = 2 + item.blob.size / (20 * 1024 * 1024);
    return withTimeout(fetch("/api/mobile/file", { method: "POST", headers: { "Content-Type": item.type || "application/octet-stream", "X-Lumina-Name": encodeURIComponent(item.name || ""), Authorization: `Bearer ${token}` }, body: item.blob }), minutes * 60000);
  }

  // Pasa de «en espera» a «ya está en tu Mac» en un solo paso, con lo último que se eligió (carpeta, etiquetas).
  async function markSent(id, build) {
    const database = await db();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(["queue", "sent"], "readwrite");
      const queue = transaction.objectStore("queue");
      let latest = null;
      queue.get(id).onsuccess = (event) => {
        latest = event.target.result || null;
        queue.delete(id);
        transaction.objectStore("sent").add(build(latest));
      };
      transaction.oncomplete = () => resolve(latest);
      transaction.onerror = () => reject(transaction.error);
    });
  }
  const markError = (id, error) => update("queue", id, (item) => ({ ...item, attempts: (item.attempts || 0) + 1, error }));
  async function update(store, id, change) {
    const database = await db();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(store, "readwrite");
      const objects = transaction.objectStore(store);
      // Si ya no está (se envió o se quitó mientras tanto), no se vuelve a crear.
      objects.get(id).onsuccess = (event) => { if (event.target.result) objects.put(change(event.target.result)); };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  }

  async function toBase64(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(index, index + 0x8000));
    return btoa(binary);
  }

  function withTimeout(promise, ms) {
    return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new TypeError("timeout")), ms))]);
  }

  async function request(path, token, body, ms = 60000) {
    return withTimeout(fetch(path, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), ms);
  }

  // ¿Está la Mac al alcance? (en casa, con LUMINA encendida)
  async function ping() {
    const token = await getMeta("token");
    if (!token) return { state: "unpaired" };
    try {
      const response = await patientGet("/api/extension/ping", token, 5000);
      if (response.status === 401) return { state: "revoked" };
      if (!response.ok) return { state: "away" };
      const data = await response.json();
      return { state: "online", name: data.profile && data.profile.name };
    } catch { return { state: "away" }; }
  }

  // Android encuentra la Mac por su nombre (….local) y a veces falla o tarda aunque esté al lado:
  // antes de decir «sin conexión» se intenta tres veces.
  async function patientGet(path, token, ms) {
    for (let attempt = 1; ; attempt += 1) {
      try { return await withTimeout(fetch(path, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" }), ms); }
      catch (error) { if (attempt === 3) throw error; await new Promise((resolve) => setTimeout(resolve, 500 * attempt)); }
    }
  }

  const asleep = (response) => response.status >= 502 && response.status <= 504;

  let flushing = null;
  let again = false;
  async function flushOnce() {
    const token = await getMeta("token");
    if (!token) return { sent: 0, pending: (await list("queue")).length, state: "unpaired" };
    const items = (await list("queue")).sort((a, b) => a.id - b.id);
    let sent = 0;
    // Primero se confirma que la Mac está (con reintentos): lo que se envía no se repite, para no guardarlo dos veces.
    if (items.length) { const link = await ping(); if (link.state !== "online") return { sent, pending: items.length, state: link.state }; }
    for (const item of items) {
      let response;
      try {
        if (item.kind === "image") response = await request("/api/extension/image", token, { bytesBase64: await toBase64(item.blob), title: item.title || "" }, 120000);
        else if (item.kind === "file") response = await sendFile(token, item);
        else if (item.kind === "url") response = await request("/api/extension/capture", token, { url: item.url, title: item.title || "", description: item.text || "", mode: "process" });
        else response = await request("/api/mobile/note", token, { text: item.text });
      } catch {
        // La Mac no está al alcance: todo queda en la bandeja para el próximo intento.
        return { sent, pending: items.length - sent, state: "away" };
      }
      if (response.status === 401) return { sent, pending: items.length - sent, state: "revoked" };
      // La puerta de la Mac contesta pero LUMINA está apagada: no es culpa del archivo, sigue en espera.
      if (asleep(response)) return { sent, pending: items.length - sent, state: "away" };
      let data = {};
      try { data = await response.json(); } catch { data = {}; }
      if (response.ok) {
        const label = item.kind === "file" ? (data.title || item.name) : item.kind === "image" ? (item.title || (item.name || "").replace(/\.[a-z0-9]+$/i, "") || "Imagen") : item.kind === "url" ? (data.title || item.title || item.url) : item.text.slice(0, 80);
        const latest = await markSent(item.id, () => ({ batch: item.batch || "", kind: item.kind, xPost: item.kind === "url" && isXPost(item.url), label, luminaId: data.id || "", luminaUrl: data.luminaUrl || "", sentAt: Date.now(), duplicate: Boolean(data.duplicate) }));
        // La carpeta y las etiquetas que se eligieron mientras esperaba salen como cambios, justo después.
        if (latest && data.id) {
          for (const folderId of latest.folderIds || (latest.folderId ? [latest.folderId] : [])) await queueOp({ action: "folder", itemId: data.id, folderId });
          if ((latest.tags || []).length) await queueOp({ action: "tags", itemId: data.id, tags: latest.tags });
          if (latest.card) await queueOp({ action: "card", itemId: data.id, ...latest.card });
        }
        sent += 1;
      } else {
        await markError(item.id, data.error || `Error ${response.status}`);
      }
    }
    // Se guardan solo los últimos 60 enviados.
    const history = (await list("sent")).sort((a, b) => b.sentAt - a.sentAt);
    for (const old of history.slice(60)) await remove("sent", old.id);
    return { sent, pending: (await list("queue")).length, state: "online" };
  }

  // Cambio hecho en el celular: se aplica ya en la copia local y se envía a la Mac en cuanto esté al alcance.
  async function applyLocal(op) {
    const library = await getMeta("library");
    if (!library) return;
    const item = library.items.find((entry) => entry.id === op.itemId);
    if (!item) return;
    if (op.action === "consume") item.consumedAt = new Date().toISOString();
    if (op.action === "unconsume") item.consumedAt = null;
    if (op.action === "pin") item.pinned = true;
    if (op.action === "unpin") item.pinned = false;
    if (op.action === "note") item.note = op.content.trim() ? { content: op.content, updatedAt: item.note ? item.note.updatedAt : "" } : null;
    if (op.action === "folder" && !item.folderIds.includes(op.folderId)) item.folderIds.push(op.folderId);
    if (op.action === "tags") addTags(item, op.tags);
    await setMeta("library", library);
  }

  function addTags(item, names) {
    for (const name of names) if (!item.tags.some((tag) => tag.name.toLocaleLowerCase("es") === name.toLocaleLowerCase("es"))) item.tags.push({ name, catalog: false });
  }

  async function queueOp(op) {
    const ops = await list("ops");
    // Para la nota y los interruptores basta con el último cambio pendiente de cada fuente.
    const family = (entry) => entry.action === "note" ? "note" : entry.action === "folder" ? `folder:${entry.folderId}` : entry.action.replace(/^un/, "");
    const previous = ops.find((entry) => entry.itemId === op.itemId && family(entry) === family(op));
    if (previous) {
      await remove("ops", previous.id);
      if (op.action === "tags") op = { ...op, tags: [...new Set([...previous.tags, ...op.tags])].slice(0, 12) };
      if (op.action === "card") op = { ...previous, ...op, id: undefined, error: undefined };
      if (op.action !== "note" && previous.action !== op.action) { await applyLocal(op); return; }
      if (op.action === "note") op.baseUpdatedAt = previous.baseUpdatedAt;
    }
    await add("ops", { ...op, createdAt: Date.now() });
    await applyLocal(op);
  }

  async function flushOps(token) {
    const ops = (await list("ops")).sort((a, b) => a.id - b.id);
    for (const op of ops) {
      let response;
      try { response = await request("/api/mobile/action", token, { action: op.action, id: op.itemId, content: op.content, baseUpdatedAt: op.baseUpdatedAt, folderId: op.folderId, tags: op.tags, cardDisplay: op.cardDisplay, withReplies: op.withReplies }); }
      catch { return "away"; }
      if (response.status === 401) return "revoked";
      if (asleep(response)) return "away";
      // Aceptado, o la fuente ya no existe: en ambos casos sale de la lista. Otros errores se reintentan luego.
      if (response.ok || response.status === 404) await remove("ops", op.id);
      else { let data = {}; try { data = await response.json(); } catch { data = {}; } await put("ops", { ...op, error: data.error || `Error ${response.status}` }); }
    }
    return "online";
  }

  async function syncLibrary() {
    const token = await getMeta("token");
    if (!token) return { state: "unpaired" };
    const opsState = await flushOps(token);
    if (opsState !== "online") return { state: opsState };
    let library;
    try {
      const response = await patientGet("/api/mobile/library", token, 30000);
      if (response.status === 401) return { state: "revoked" };
      if (!response.ok) return { state: "away" };
      library = await response.json();
    } catch { return { state: "away" }; }
    // Lo que se cambió en el celular mientras bajaba la copia sigue mandando.
    for (const op of (await list("ops")).sort((a, b) => a.id - b.id)) {
      const item = library.items.find((entry) => entry.id === op.itemId);
      if (!item) continue;
      if (op.action === "consume") item.consumedAt = item.consumedAt || new Date().toISOString();
      if (op.action === "unconsume") item.consumedAt = null;
      if (op.action === "pin" || op.action === "unpin") item.pinned = op.action === "pin";
      if (op.action === "note") item.note = op.content.trim() ? { content: op.content, updatedAt: item.note ? item.note.updatedAt : "" } : null;
      if (op.action === "folder" && !item.folderIds.includes(op.folderId)) item.folderIds.push(op.folderId);
      if (op.action === "tags") addTags(item, op.tags);
    }
    await setMeta("library", library);
    await setMeta("libraryAt", Date.now());
    void syncThumbs(token, library.items);
    return { state: "online", count: library.items.length };
  }

  let thumbing = null;
  function syncThumbs(token, items) {
    if (thumbing) return thumbing;
    thumbing = (async () => {
      const wanted = new Map(items.filter((item) => item.thumb).map((item) => [item.id, item.thumb]));
      for (const key of await keys("thumbs")) if (!wanted.has(key)) await remove("thumbs", key);
      const missing = [];
      for (const [id, version] of wanted) { const stored = await getOne("thumbs", id); if (!stored || stored.version !== version) missing.push([id, version]); }
      const worker = async () => {
        while (missing.length) {
          const [id, version] = missing.shift();
          try {
            const response = await withTimeout(fetch(`/api/mobile/thumb/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${token}` } }), 20000);
            if (response.ok) await putKey("thumbs", id, { version, blob: await response.blob() });
            else if (response.status === 404) await putKey("thumbs", id, { version, blob: null });
          } catch { return; }
          notifyThumb(id);
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
    })().finally(() => { thumbing = null; });
    return thumbing;
  }
  let thumbListener = null;
  function notifyThumb(id) { if (thumbListener) thumbListener(id); }
  function onThumb(listener) { thumbListener = listener; }
  const getThumb = (id) => getOne("thumbs", id);

  // Al desvincular, la copia sale del celular.
  // Preguntar a la Mac (a una fuente o a toda la biblioteca). Necesita estar en casa.
  async function ask(question, id, history) {
    const token = await getMeta("token");
    if (!token) return { error: "Vincula el celular primero." };
    if ((await ping()).state !== "online") return { error: "Tu Mac no está al alcance. El chat funciona en casa." };
    try {
      const response = await request("/api/mobile/ask", token, { question, id, history }, 120000);
      const data = await response.json().catch(() => ({}));
      return response.ok ? data : { error: data.error || "No se pudo responder." };
    } catch (error) { return { error: error.message === "timeout" ? "Tu Mac tardó demasiado en responder. Prueba otra vez." : "Se cortó la conexión con tu Mac. Prueba otra vez." }; }
  }

  // Enlace temporal a la copia del Mac (video, audio o PDF). La primera vez puede tardar: el Mac la baja.
  async function play(id) {
    const token = await getMeta("token");
    if (!token) return { error: "Vincula el celular primero." };
    if ((await ping()).state !== "online") return { error: "Se ve cuando tu Mac está al alcance." };
    try {
      const response = await request("/api/mobile/play", token, { id }, 270000);
      const data = await response.json().catch(() => ({}));
      return response.ok ? data : { error: data.error || "No se pudo abrir." };
    } catch { return { error: "Se ve cuando tu Mac está al alcance." }; }
  }

  // Cómo va lo que se compartió: lo que espera, lo que falló y lo que ya está en la Mac.
  async function batchStatus(batch) {
    const database = await db();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(["queue", "sent"], "readonly");
      const queue = transaction.objectStore("queue").getAll();
      const sent = transaction.objectStore("sent").getAll();
      transaction.oncomplete = () => {
        const mine = queue.result.filter((item) => item.batch === batch);
        const done = sent.result.filter((item) => item.batch === batch);
        resolve({ waiting: mine.filter((item) => !item.error).length, error: (mine.find((item) => item.error) || {}).error || "", failed: mine.filter((item) => item.error).length, sent: done.length, xPost: mine.some((item) => item.kind === "url" && isXPost(item.url)) || done.some((item) => item.xPost), duplicate: done.length > 0 && done.every((item) => item.duplicate) });
      };
      transaction.onerror = () => reject(transaction.error);
    });
  }

  // Carpeta y etiquetas para lo recién compartido: lo que sigue en espera se marca; lo ya enviado va como cambio.
  // Se decide en un solo paso para no perder la elección si justo en ese momento se está enviando.
  async function organizeBatch(batch, { folderId = "", tags = [], card = null }) {
    const database = await db();
    const delivered = await new Promise((resolve, reject) => {
      const transaction = database.transaction(["queue", "sent"], "readwrite");
      const queue = transaction.objectStore("queue");
      const ids = [];
      queue.getAll().onsuccess = (event) => event.target.result.filter((item) => item.batch === batch).forEach((item) => queue.put({ ...item, folderIds: folderId ? [...new Set([...(item.folderIds || []), folderId])] : item.folderIds, tags: [...new Set([...(item.tags || []), ...tags])].slice(0, 12), card: card ? { ...item.card, ...card } : item.card }));
      transaction.objectStore("sent").getAll().onsuccess = (event) => event.target.result.filter((item) => item.batch === batch && item.luminaId).forEach((item) => ids.push(item.luminaId));
      transaction.oncomplete = () => resolve(ids);
      transaction.onerror = () => reject(transaction.error);
    });
    for (const itemId of delivered) {
      if (folderId) await queueOp({ action: "folder", itemId, folderId });
      if (tags.length) await queueOp({ action: "tags", itemId, tags });
      if (card) await queueOp({ action: "card", itemId, ...card });
    }
  }

  async function forget() {
    await setMeta("token", null);
    await setMeta("library", null);
    await setMeta("libraryAt", null);
    await setMeta("chat", null);
    await clear("thumbs");
    await clear("ops");
  }

  // Si llega algo nuevo mientras se envía, se manda en la misma tanda.
  function flush() {
    if (flushing) { again = true; return flushing; }
    // Un solo envío a la vez entre la página y el servicio en segundo plano: si no, una nota podría llegar dos veces.
    const alone = (task) => self.navigator.locks ? self.navigator.locks.request("lumina-flush", task) : task();
    flushing = alone(async () => {
      let total = 0;
      let last;
      do { again = false; last = await flushOnce(); total += last.sent; } while (again && last.state === "online");
      if (last.state === "online") { const token = await getMeta("token"); if (token) await flushOps(token); }
      return { ...last, sent: total };
    }).finally(() => { flushing = null; });
    return flushing;
  }

  scope.LuminaCore = { getMeta, setMeta, list, remove, put, enqueueShare, flush, ping, firstUrl, queueOp, syncLibrary, getThumb, onThumb, forget, ask, play, batchStatus, organizeBatch };
})(self);
