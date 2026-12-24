import { ensureBudget, getAIProvider, getGemini, getOpenAI, GEMINI_TEXT_MODEL, openAICostFor, recordUsage, TAG_MODEL } from "./ai";

// Una pregunta a la IA configurada con respuesta en JSON. Respeta el tope mensual y anota el gasto.
export async function askJson<T>(kind: string, system: string, prompt: string, schema: Record<string, unknown>): Promise<Partial<T>> {
  ensureBudget();
  if (getAIProvider() === "gemini") {
    const response = await getGemini()!.models.generateContent({ model: GEMINI_TEXT_MODEL, contents: prompt, config: { systemInstruction: `${system} Responde únicamente JSON válido.`, responseMimeType: "application/json", responseJsonSchema: schema } });
    const usage = response.usageMetadata;
    if (usage) recordUsage(kind, GEMINI_TEXT_MODEL, usage.promptTokenCount || 0, usage.candidatesTokenCount || 0, 0);
    return JSON.parse(response.text || "{}");
  }
  const response = await getOpenAI()!.responses.create({ model: TAG_MODEL, input: [{ role: "system", content: system }, { role: "user", content: prompt }], text: { format: { type: "json_schema", name: kind, strict: true, schema } } });
  if (response.usage) recordUsage(kind, TAG_MODEL, response.usage.input_tokens, response.usage.output_tokens, openAICostFor(TAG_MODEL, response.usage.input_tokens, response.usage.output_tokens));
  return JSON.parse(response.output_text || "{}");
}
