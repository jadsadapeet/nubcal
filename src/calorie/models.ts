/**
 * Splits GEMINI_FALLBACK_MODELS and drops blanks, the main model, and repeats: a model listed twice
 * would be called again after its 429 and could get up to 4 calls for one photo.
 */
export function parseFallbackModels(mainModel: string, raw: string | undefined): string[] {
  const seen = new Set([mainModel]);
  const models: string[] = [];
  for (const m of (raw ?? '').split(',').map((s) => s.trim())) {
    if (!m || seen.has(m)) continue;
    seen.add(m);
    models.push(m);
  }
  return models;
}
