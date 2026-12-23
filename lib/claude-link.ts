import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Llave de este Mac para que Claude y ChatGPT consulten LUMINA. Vive fuera de la biblioteca (no viaja por iCloud)
// y solo la lee tu usuario. Si no existe, están desconectados.
export function claudeKeyPath() {
  return process.env.LUMINA_CLAUDE_KEY || path.join(os.homedir(), "Library", "Application Support", "LUMINA", "claude-key");
}

function currentKey() {
  try { return fs.readFileSync(/* turbopackIgnore: true */ claudeKeyPath(), "utf8").trim(); } catch { return ""; }
}

export const claudeConnected = () => currentKey().length >= 32;

export function connectClaude() {
  if (claudeConnected()) return;
  fs.mkdirSync(path.dirname(claudeKeyPath()), { recursive: true });
  fs.writeFileSync(claudeKeyPath(), `${crypto.randomBytes(32).toString("hex")}\n`, { mode: 0o600 });
}

export function disconnectClaude() {
  fs.rmSync(claudeKeyPath(), { force: true });
}

export function isClaudeRequest(request: Request) {
  const sent = Buffer.from((request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim());
  const key = Buffer.from(currentKey());
  return key.length >= 32 && sent.length === key.length && crypto.timingSafeEqual(sent, key);
}
