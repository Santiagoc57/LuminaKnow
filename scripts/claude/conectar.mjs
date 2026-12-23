#!/usr/bin/env node
// Conecta Claude (la app y Claude Code) y ChatGPT (la app y Codex) con LUMINA en este Mac. Se puede repetir sin problema.
// Guarda una copia de cada configuración antes de tocarla y no cambia nada más de ellas.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const home = os.homedir();
const support = path.join(home, "Library", "Application Support");
const entry = { command: process.execPath, args: [path.join(path.dirname(fileURLToPath(import.meta.url)), "lumina-mcp.mjs")] };

const key = path.join(support, "LUMINA", "claude-key");
if (!fs.existsSync(key)) {
  fs.mkdirSync(path.dirname(key), { recursive: true });
  fs.writeFileSync(key, `${crypto.randomBytes(32).toString("hex")}\n`, { mode: 0o600 });
}

function register(file, name, server) {
  if (!fs.existsSync(file)) { console.log(`${name}: no está en este Mac`); return; }
  const before = fs.readFileSync(file, "utf8");
  const config = JSON.parse(before);
  if (JSON.stringify(config.mcpServers?.lumina) === JSON.stringify(server)) { console.log(`${name}: ya estaba conectado`); return; }
  fs.writeFileSync(`${file}.antes-de-lumina`, before, { mode: 0o600 });
  config.mcpServers = { ...config.mcpServers, lumina: server };
  const temporary = `${file}.lumina-tmp`;
  fs.writeFileSync(temporary, JSON.stringify(config, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, file);
  console.log(`${name}: conectado`);
}
register(path.join(support, "Claude", "claude_desktop_config.json"), "App de Claude", entry);
register(path.join(home, ".claude.json"), "Claude Code", { type: "stdio", ...entry, env: {} });

// ChatGPT y Codex comparten un archivo TOML: se añade la sección al final y el resto queda tal cual.
function registerCodex(file) {
  const name = "ChatGPT y Codex";
  if (!fs.existsSync(file)) { console.log(`${name}: no está en este Mac`); return; }
  const before = fs.readFileSync(file, "utf8");
  const section = `[mcp_servers.lumina]\ncommand = ${JSON.stringify(entry.command)}\nargs = ${JSON.stringify(entry.args)}\n`;
  if (before.includes(section)) { console.log(`${name}: ya estaba conectado`); return; }
  if (/^\s*\[\s*mcp_servers\s*\.\s*["']?lumina["']?\s*[\].]/m.test(before)) { console.log(`${name}: ya hay otra conexión llamada lumina en ${file}; no la toqué`); return; }
  fs.writeFileSync(`${file}.antes-de-lumina`, before, { mode: 0o600 });
  const temporary = `${file}.lumina-tmp`;
  fs.writeFileSync(temporary, `${before.trimEnd()}\n\n${section}`, { mode: 0o600 });
  fs.renameSync(temporary, file);
  console.log(`${name}: conectado`);
}
registerCodex(path.join(process.env.CODEX_HOME || path.join(home, ".codex"), "config.toml"));
console.log("Cierra y abre Claude y ChatGPT para que aparezca LUMINA.");
