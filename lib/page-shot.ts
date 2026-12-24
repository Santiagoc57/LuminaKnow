import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

// Captura de pantalla de una web desde este Mac, con Chrome (o Brave/Edge) sin ventana. Sirve para
// regenerar la portada de una tarjeta web cuando la extensión no la tomó o salió en blanco.
export const BROWSERS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
];

export async function screenshotPage(url: string): Promise<Uint8Array | null> {
  if (!/^https?:\/\//i.test(url)) return null;
  const browser = BROWSERS.find((candidate) => fs.existsSync(candidate));
  if (!browser) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lumina-shot-"));
  const file = path.join(dir, "shot.png");
  try {
    await run(browser, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--mute-audio", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${path.join(dir, "profile")}`, "--window-size=1280,800", "--virtual-time-budget=6000", `--screenshot=${file}`, url], { timeout: 40_000 });
    if (!fs.existsSync(file)) return null;
    const bytes = new Uint8Array(fs.readFileSync(file));
    return bytes.length > 5000 ? bytes : null;
  } catch { return null; }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// Plan B: la imagen que la propia web declara para compartir (og:image).
export async function shareImage(url: string): Promise<Uint8Array | null> {
  try {
    const html = await (await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (Macintosh) LUMINA" }, signal: AbortSignal.timeout(12_000) })).text();
    const match = html.match(/<meta[^>]+(?:property|name)=["'](?:og:image|twitter:image)["'][^>]*content=["']([^"']+)/i) || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["'](?:og:image|twitter:image)/i);
    if (!match) return null;
    const image = await fetch(new URL(match[1], url), { signal: AbortSignal.timeout(12_000) });
    return image.ok ? new Uint8Array(await image.arrayBuffer()) : null;
  } catch { return null; }
}

// Respaldo: si al guardar una web la extensión no mandó su captura (Firefox sin permiso, clic derecho, celular,
// Telegram…), LUMINA toma la suya unos segundos después. Las redes, videos, películas y productos conservan su imagen.
const KEEP_OWN_IMAGE = /(^|\.)(x\.com|twitter\.com|reddit\.com|youtube\.com|youtu\.be|instagram\.com|facebook\.com|tiktok\.com|vimeo\.com)$/;
export function ensureScreenshotCover(videoId: string, delayMs = 20_000) {
  const timer = setTimeout(() => void (async () => {
    const { getDb, refreshVideoSearch } = await import("./db");
    const { saveMedia, sniffImage } = await import("./media");
    const { makeId } = await import("./utils");
    const db = getDb();
    const row = db.prepare("SELECT url, thumbnail_url AS thumb, source_type AS type FROM videos WHERE id = ?").get(videoId) as { url: string; thumb: string; type: string } | undefined;
    if (!row || row.type !== "web" || /^\/api\/media\/cover_/.test(row.thumb || "")) return;
    const meta = db.prepare("SELECT metadata_json AS json FROM source_items WHERE video_id = ? AND ordinal = 0").get(videoId) as { json: string } | undefined;
    if (meta && /"sourceKind":"(movie|product|substack)"/.test(meta.json)) return;
    try { if (KEEP_OWN_IMAGE.test(new URL(row.url).hostname.replace(/^www\./, ""))) return; } catch { return; }
    const bytes = await screenshotPage(row.url);
    const kind = bytes ? sniffImage(bytes) : null;
    if (!bytes || !kind) return;
    const { url } = saveMedia(makeId("cover"), bytes, kind);
    db.transaction(() => {
      db.prepare("UPDATE videos SET thumbnail_url = ?, updated_at = ? WHERE id = ?").run(url, new Date().toISOString(), videoId);
      db.prepare("UPDATE source_items SET preview_url = ? WHERE video_id = ? AND ordinal = 0").run(url, videoId);
    })();
    refreshVideoSearch(videoId);
    console.log(`[LUMINA] Portada tomada por LUMINA para ${row.url}`);
  })().catch(() => undefined), delayMs);
  timer.unref?.();
}

// ---- Página completa (como mymind): se puede bajar dentro del marco de la web ----
// Se habla con Chrome por su protocolo (sin dependencias): ventana de 1280×800 y captura de todo lo que mide la página.

const MAX_HEIGHT = 9000;

async function chromeFullPage(url: string): Promise<Buffer | null> {
  const browser = BROWSERS.find((candidate) => fs.existsSync(candidate));
  if (!browser || !/^https?:\/\//i.test(url)) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lumina-page-"));
  const child = spawn(browser, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--mute-audio", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${dir}`, "--remote-debugging-pipe", "about:blank"], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  const input = child.stdio[3] as NodeJS.WritableStream;
  const output = child.stdio[4] as NodeJS.ReadableStream;
  let nextId = 0;
  let buffer = "";
  const waiting = new Map<number, (value: { result?: Record<string, unknown>; error?: unknown }) => void>();
  const events: Array<(method: string) => void> = [];
  output.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    let end: number;
    while ((end = buffer.indexOf("\0")) >= 0) {
      const message = JSON.parse(buffer.slice(0, end)) as { id?: number; method?: string; result?: Record<string, unknown>; error?: unknown };
      buffer = buffer.slice(end + 1);
      if (message.id !== undefined) { waiting.get(message.id)?.(message); waiting.delete(message.id); }
      else if (message.method) events.forEach((listener) => listener(message.method!));
    }
  });
  const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string) => new Promise<Record<string, unknown>>((resolve, reject) => {
    const id = ++nextId;
    waiting.set(id, (message) => message.error ? reject(new Error(JSON.stringify(message.error))) : resolve(message.result ?? {}));
    input.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
  });
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  try {
    return await Promise.race([
      (async () => {
        const { targetId } = await send("Target.createTarget", { url: "about:blank" }) as { targetId: string };
        const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true }) as { sessionId: string };
        await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }, sessionId);
        await send("Page.enable", {}, sessionId);
        const loaded = new Promise<void>((resolve) => events.push((method) => { if (method === "Page.loadEventFired") resolve(); }));
        await send("Page.navigate", { url }, sessionId);
        await Promise.race([loaded, wait(15_000)]);
        // Baja poco a poco para que carguen las imágenes perezosas, y vuelve arriba.
        await send("Runtime.evaluate", { expression: `(async () => { for (let y = 0; y < Math.min(document.documentElement.scrollHeight, ${MAX_HEIGHT}); y += 700) { window.scrollTo(0, y); await new Promise(r => setTimeout(r, 120)); } window.scrollTo(0, 0); })()`, awaitPromise: true }, sessionId).catch(() => undefined);
        await wait(1200);
        const metrics = await send("Page.getLayoutMetrics", {}, sessionId) as { cssContentSize?: { height: number } };
        const height = Math.max(800, Math.min(MAX_HEIGHT, Math.round(metrics.cssContentSize?.height || 800)));
        const shot = await send("Page.captureScreenshot", { format: "jpeg", quality: 80, captureBeyondViewport: true, clip: { x: 0, y: 0, width: 1280, height, scale: 1 } }, sessionId) as { data?: string };
        return shot.data ? Buffer.from(shot.data, "base64") : null;
      })(),
      wait(60_000).then(() => null),
    ]);
  } catch { return null; }
  finally {
    child.kill("SIGKILL");
    // Chrome tarda un momento en soltar su carpeta temporal.
    setTimeout(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* se limpia en otra ocasión */ } }, 3000).unref();
  }
}

function pageShotPath(videoId: string) {
  const dataDir = process.env.LUMINA_DATA_DIR || path.join(/* turbopackIgnore: true */ process.cwd(), "data");
  const dir = path.join(dataDir, "pageshots");
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${videoId.replace(/[^a-zA-Z0-9_]/g, "")}.webp`);
}

const pendingShots = new Map<string, Promise<Buffer | null>>();
export function fullPageShot(videoId: string, url: string, options: { refresh?: boolean } = {}) {
  const file = pageShotPath(videoId);
  if (!options.refresh && fs.existsSync(file)) return Promise.resolve(fs.readFileSync(/* turbopackIgnore: true */ file));
  if (!pendingShots.has(file)) pendingShots.set(file, (async () => {
    const jpeg = await chromeFullPage(url);
    if (!jpeg) return null;
    const sharp = (await import("sharp")).default;
    const bytes = await sharp(jpeg).resize({ width: 1000 }).webp({ quality: 72 }).toBuffer();
    fs.writeFileSync(file, bytes);
    return bytes;
  })().catch(() => null).finally(() => pendingShots.delete(file)));
  return pendingShots.get(file)!;
}
export function dropFullPageShot(videoId: string) { fs.rmSync(pageShotPath(videoId), { force: true }); }
