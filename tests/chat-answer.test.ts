import assert from "node:assert/strict";
import test from "node:test";
import { answerSources, briefForAI, briefForPerson, historyText, parseAnswer, readableAnswer, resolvePicks } from "../lib/chat-answer";
import type { Citation } from "../lib/types";

const citation = (ref: number, videoId: string, videoTitle: string, videoUrl = `https://x.com/${videoId}`): Citation => ({ ref, videoId, videoTitle, videoUrl, label: videoTitle, text: `Texto de ${videoTitle}`, startSeconds: 0, endSeconds: 0, sourceType: "x", sourceKind: "summary" });
const citations = [citation(1, "a", "Interfaz de viaje"), citation(3, "b", "Bibliotecas"), citation(4, "a", "Interfaz de viaje"), citation(6, "c", "Mi PDF", "local://pdf/c.pdf")];
const content = `@@TEMA
Interfaces móviles con animación.
@@RESPUESTA
Empieza por la de viaje [S1].

### Pasos
- Mira [S3 0:10]
@@GUARDADOS
- [S1] Inspiración | Pase de abordar animado
- [S4] Repetida | Es el mismo guardado
- **[S3]** «Bibliotecas»: animación | Motion Primitives
- [S9] Inventada | No existe
**@@RELACIONADOS**
- [S6] Referencia | Un documento
@@FALTA
No hay una guía completa [S1].
@@SEGUIR
- Solo las de móvil
- Compáralas en una tabla`;

test("ordena la respuesta por secciones y junta las citas por guardado", () => {
  const parsed = parseAnswer(content);
  assert.equal(parsed.topic, "Interfaces móviles con animación");
  assert.match(parsed.body, /^Empieza por la de viaje/);
  assert.deepEqual(parsed.next, ["Solo las de móvil", "Compáralas en una tabla"]);
  const sources = answerSources(content, citations);
  assert.deepEqual(sources.map((source) => source.videoId), ["a", "b", "c"]);
  const { picks, related } = resolvePicks(parsed, sources);
  assert.deepEqual(picks.map((pick) => [pick.source.videoId, pick.label, pick.reason]), [["a", "Inspiración", "Pase de abordar animado"], ["b", "Animación", "Motion Primitives"]]);
  assert.deepEqual(related.map((pick) => pick.source.videoId), ["c"]);
});

test("una respuesta antigua o sin secciones queda igual", () => {
  const old = "**Las más directas**\n- «Una» [S2]\n- «Otra» [S5]";
  const parsed = parseAnswer(old);
  assert.equal(parsed.body, old);
  assert.equal(parsed.picks.length, 0);
  const withoutRefs = [citation(0, "a", "Una"), citation(0, "b", "Otra")];
  assert.deepEqual(answerSources(old, withoutRefs).map((source) => source.refs), [[2], [5]]);
});

test("los textos para compartir no llevan marcas internas ni rutas locales", () => {
  for (const text of [briefForPerson(content, citations), briefForAI(content, citations, ["algo apra moviles"]), readableAnswer(content, citations), historyText([{ role: "assistant", content, citations }])]) {
    assert.doesNotMatch(text, /\[S\d|@@|local:\/\//);
    assert.match(text, /Interfaz de viaje/);
  }
  assert.match(briefForPerson(content, citations), /https:\/\/x\.com\/a/);
  assert.doesNotMatch(briefForPerson(content, citations), /Mi PDF/);
  assert.match(briefForAI(content, citations, ["p", "¿y cuál?"], () => ["Idea central"]), /1\. p\n2\. ¿y cuál\?[\s\S]*Idea central/);
});
