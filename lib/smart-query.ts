import { GEMINI_TEXT_MODEL, getGemini, getOpenAI, LIGHT_MODEL, openAICostFor, recordUsage, type AIProvider } from "./ai";

// Lo que la persona quiso decir: la pregunta bien escrita, otras formas de buscarla y palabras del mismo tema.
export type SmartQuery = { intent: string; searches: string[]; terms: string[] };

const EMPTY: SmartQuery = { intent: "", searches: [], terms: [] };
const STOP = new Set("algo algun alguna algunas alguno algunos ante aqui asi aun cada como con cosa cosas cual cuales cuando cuanto del demas desde donde dos ella ellas ellos entre era eran eres esa esas ese eso esos esta estan estas este esto estos fue gusta hacer hacia hay hasta las los mas mejor mejores mis mucho muy nada necesito para pero por porque puede puedo que quien quiero ser sin sobre solo son sus tal tambien tengo tiene todo todos tus una unas uno unos usar util utiles ver the and for with from what how".split(" "));

const INSTRUCTION = `Preparas búsquedas en la biblioteca personal de alguien: publicaciones, videos, artículos, notas e imágenes, casi todo en español y parte en inglés. La pregunta suele ser corta, vaga o con faltas. Deduce qué busca y con qué otras palabras podría estar guardado. Responde solo con estas tres líneas:
INTENCION: la petición bien escrita, en una frase, sin inventar requisitos
BUSQUEDAS: 4 frases cortas separadas por | que digan lo mismo desde ángulos distintos: sinónimos, el término profesional, un caso concreto y una en inglés
TERMINOS: de 10 a 16 palabras o expresiones de una a tres palabras separadas por | : sinónimos, siglas, términos en inglés y herramientas o conceptos muy ligados
Ejemplo para «animaciones para celulares»:
INTENCION: Recursos y ejemplos de animaciones para interfaces de aplicaciones móviles
BUSQUEDAS: microinteracciones en apps móviles | motion design para interfaces UI/UX | transiciones de pantalla en un smartphone | mobile app UI animation
TERMINOS: smartphone | móvil | celular | app | iPhone | Android | UI | UX | interfaz | microinteracción | transición | motion | animation | mobile | prototipo
No amplíes a temas solo vecinos. Si la pregunta sigue una conversación, complétala con ella.`;

export function normalizeText(text: string) {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// «móvil» encuentra «móviles»; las siglas cortas (UI, UX) solo como palabra completa.
function matcher(term: string) {
  const text = normalizeText(term).trim();
  const root = text.endsWith("iones") ? text.slice(0, -2) : text.length > 5 ? text.replace(/(as|os|es|s|a|o)$/, "") : text.length > 3 ? text.replace(/s$/, "") : text;
  return new RegExp(`(?<![a-z0-9])${escaped(root)}${text.length > 3 ? "" : "(?![a-z0-9])"}`);
}

// Palabras con contenido, sin tildes ni relleno («algo», «para»…).
export function meaningful(text: string) {
  return [...new Set(normalizeText(text).match(/[a-z0-9ñ]{2,}/g) ?? [])].filter((word) => !STOP.has(word) && (word.length > 2 || /^(ui|ux|ia|ai|3d)$/.test(word)));
}

// Cuánto coincide un texto con la pregunta (sus palabras con contenido) o con las ideas relacionadas. De 0 a 1.
export function wordScorer(question: string, terms: string[]) {
  const own = meaningful(question).map(matcher);
  const related = [...new Set(terms.map((term) => normalizeText(term).trim()))].filter((term) => term.length > 1 && !STOP.has(term)).map(matcher);
  return (text: string) => {
    const haystack = normalizeText(text);
    const direct = own.length ? own.filter((word) => word.test(haystack)).length / own.length : 0;
    // Con 4 ideas del tema ya es claramente de lo mismo; una sola palabra suelta dice poco.
    const near = related.length ? Math.min(1, related.filter((word) => word.test(haystack)).length / 4) * 0.85 : 0;
    return Math.max(direct, near);
  };
}

export function parseSmartQuery(text: string): SmartQuery {
  const line = (name: string) => normalizeLine(text.split("\n").find((item) => normalizeText(item).replace(/^[\s*#-]+/, "").startsWith(name)) || "");
  const list = (value: string, limit: number) => [...new Set(value.split("|").map((item) => item.trim()).filter((item) => item.length > 1 && item.length < 120))].slice(0, limit);
  return { intent: line("intencion").slice(0, 300), searches: list(line("busquedas"), 5), terms: list(line("terminos"), 18) };
}

const normalizeLine = (line: string) => line.replace(/^[^:]*:\s*/, "").replace(/\*\*/g, "").trim();

// Una consulta pequeña al modelo ligero antes de buscar. Si tarda o falla, se busca con la pregunta tal cual.
export async function understandQuestion(question: string, previousQuestion: string, provider: AIProvider): Promise<SmartQuery> {
  if (provider === "none") return EMPTY;
  const prompt = `${previousQuestion ? `Pregunta anterior: ${previousQuestion.slice(0, 500)}\n` : ""}Pregunta: ${question.slice(0, 1_500)}`;
  const ask = async () => {
    if (provider === "gemini") {
      const response = await getGemini()!.models.generateContent({ model: GEMINI_TEXT_MODEL, contents: prompt, config: { systemInstruction: INSTRUCTION } });
      const usage = response.usageMetadata;
      if (usage) recordUsage("smart_query", GEMINI_TEXT_MODEL, usage.promptTokenCount || 0, usage.candidatesTokenCount || 0, 0);
      return response.text || "";
    }
    const response = await getOpenAI()!.responses.create({ model: LIGHT_MODEL, reasoning: { effort: "minimal" }, input: [{ role: "system", content: INSTRUCTION }, { role: "user", content: prompt }] }, { timeout: 8_000, maxRetries: 0 });
    if (response.usage) recordUsage("smart_query", LIGHT_MODEL, response.usage.input_tokens, response.usage.output_tokens, openAICostFor(LIGHT_MODEL, response.usage.input_tokens, response.usage.output_tokens));
    return response.output_text;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = new Promise<string>((resolve) => { timer = setTimeout(() => resolve(""), 8_500); });
    return parseSmartQuery(await Promise.race([ask(), late]));
  } catch (error) {
    console.warn("No se pudo interpretar la pregunta; se busca tal cual.", error instanceof Error ? error.message : error);
    return EMPTY;
  } finally { clearTimeout(timer); }
}
