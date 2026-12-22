import assert from "node:assert/strict";
import test from "node:test";
import { parseSmartQuery, wordScorer } from "../lib/smart-query";

const smart = parseSmartQuery(`INTENCION: Animaciones para interfaces móviles
**BÚSQUEDAS:** microinteracciones en apps | mobile UI animation
TÉRMINOS: smartphone | móvil | UI | UX | microinteracción | app`);

test("lee la interpretación aunque venga con tildes o negritas", () => {
  assert.equal(smart.intent, "Animaciones para interfaces móviles");
  assert.deepEqual(smart.searches, ["microinteracciones en apps", "mobile UI animation"]);
  assert.equal(smart.terms.length, 6);
  assert.deepEqual(parseSmartQuery("no sé"), { intent: "", searches: [], terms: [] });
});

test("un guardado con otras palabras del mismo tema gana a uno que solo comparte relleno", () => {
  const score = wordScorer("algo para animaciones de celulares", smart.terms);
  const related = score("Microinteracciones UI/UX en un smartphone: diseño de apps");
  assert.ok(related > 0.6, String(related));
  assert.equal(score("Algo para hacer en casa de la abuela"), 0);
  assert.equal(score("Seguir construyendo y fluir"), 0, "UI no aparece dentro de otras palabras");
  assert.equal(score("Un animal en la selva"), 0, "animaciones no es animal");
  assert.ok(score("La animación del celular") >= 1, "singular y tildes no importan");
});
