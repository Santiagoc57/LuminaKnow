import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("Claude busca, lee, guarda notas y se puede desconectar", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "lumina-claude-test-"));
  process.env.LUMINA_DATA_DIR = directory;
  process.env.LUMINA_CLAUDE_KEY = path.join(directory, "claude-key");
  global.__luminaDb = undefined;
  const { getDb } = await import("../lib/db");
  const db = getDb();
  db.prepare("INSERT INTO profiles(id, name, pin_hash, avatar_color, created_at) VALUES('p', 'Prueba', 'x', '#000', ?)").run(new Date().toISOString());
  const { POST } = await import("../app/api/claude/route");
  const { claudeConnected, connectClaude, disconnectClaude, claudeKeyPath } = await import("../lib/claude-link");
  const { createNote } = await import("../lib/notes");
  const weather = createNote({ content: "Microinteracciones para una app móvil\nTransición suave entre pantallas", profileId: "p" });
  createNote({ content: "Receta de sopa\nCebolla y papa", profileId: "p" });

  const post = (body: unknown, key: string) => POST(new Request("http://localhost/api/claude", { method: "POST", headers: { Authorization: `Bearer ${key}` }, body: JSON.stringify(body) }));
  assert.equal((await post({ tool: "lumina_topics", args: {} }, "")).status, 401, "sin conectar, ni una llave vacía entra");
  connectClaude();
  assert.ok(claudeConnected());
  assert.equal((await fs.stat(claudeKeyPath())).mode & 0o777, 0o600);
  const key = (await fs.readFile(claudeKeyPath(), "utf8")).trim();
  assert.equal((await post({ tool: "lumina_topics", args: {} }, "x".repeat(key.length))).status, 401);
  assert.equal((await post({ tool: "lumina_delete", args: { id: weather.id } }, key)).ok, false, "no hay forma de borrar");

  // El puente de verdad, hablando con la ruta.
  const server = http.createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const answer = await POST(new Request("http://localhost/api/claude", { method: "POST", headers: { Authorization: String(request.headers.authorization) }, body }));
    response.writeHead(answer.status, { "Content-Type": "application/json" }).end(await answer.text());
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const child = spawn(process.execPath, ["scripts/claude/lumina-mcp.mjs"], { env: { ...process.env, LUMINA_PORT: String((server.address() as AddressInfo).port) }, stdio: ["pipe", "pipe", "inherit"] });
  const waiting = new Map<number, (value: never) => void>();
  let buffer = "";
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) { const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1); waiting.get(message.id)?.(message as never); }
  });
  let next = 0;
  const ask = (method: string, params = {}) => new Promise<{ result: { tools: Array<{ name: string }>; isError: boolean; content: Array<{ text: string }>; protocolVersion: string }; error?: { code: number } }>((resolve) => { next += 1; waiting.set(next, resolve as never); child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: next, method, params })}\n`); });
  const run = async (name: string, args = {}) => (await ask("tools/call", { name, arguments: args })).result;
  try {
    assert.equal((await ask("initialize", { protocolVersion: "2025-06-18" })).result.protocolVersion, "2025-06-18");
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    assert.equal((await ask("tools/list")).result.tools.length, 10);
    assert.equal((await ask("nada")).error?.code, -32601);
    const found = await run("lumina_search", { query: "animaciones para celulares", related: ["app móvil", "microinteracción", "transición", "UI"] });
    assert.match(found.content[0].text, new RegExp(`1\\. Microinteracciones[\\s\\S]*${weather.id}`));
    assert.doesNotMatch(found.content[0].text, /sopa/);
    assert.match((await run("lumina_open", { id: weather.id })).content[0].text, /Transición suave/);
    assert.equal((await run("lumina_open", { id: "no" })).isError, true);
    assert.equal((await run("lumina_image", { id: weather.id })).isError, true);
    assert.match((await run("lumina_save_note", { text: "Idea: lluvia animada" })).content[0].text, /guardada/);
    assert.match((await run("lumina_topics")).content[0].text, /3 guardados/);
    assert.match((await run("lumina_project", {})).content[0].text, /No hay proyectos activos/);
    assert.match((await run("lumina_recent", { days: 2 })).content[0].text, /3 guardados[\s\S]*Receta de sopa/);
    assert.equal((await run("lumina_related", { id: "no" })).isError, true);
    assert.equal((await run("lumina_related", { id: weather.id })).isError, false);
    assert.match((await run("lumina_add_to_space", { ids: [weather.id], space: "App de clima" })).content[0].text, /No hay un espacio/);
    assert.match((await run("lumina_add_to_space", { ids: [weather.id, "no"], space: "App de clima", create: true })).content[0].text, /No se añadió nada/);
    assert.match((await run("lumina_add_to_space", { ids: [weather.id], space: "App de clima", create: true })).content[0].text, /espacio nuevo/);
    assert.match((await run("lumina_search", { query: "microinteracciones", space: "app de clima" })).content[0].text, /1 de 1/);
    assert.equal((await run("lumina_save_link", { url: "http://localhost:3000/secreto" })).isError, true, "solo enlaces públicos");
    assert.equal((await run("lumina_save_link", { url: "https://example.com", space: "No existe" })).isError, true);
    disconnectClaude();
    assert.match((await run("lumina_topics")).content[0].text, /desconectado/);
  } finally { child.kill(); server.close(); }
});
