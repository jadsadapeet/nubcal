import type { Timing } from '../timing.js';

export interface FoodItem {
  name_th: string;
  grams: number;
  kcal: number;
  confidence: number; // 0..1
}

export const IMAGE_TYPES = ['real_photo', 'illustration', 'screenshot_or_stock'] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];

export interface CalorieEstimate {
  image_type: ImageType;
  is_food: boolean;
  items: FoodItem[];
}

export interface EstimateResult {
  estimate: CalorieEstimate;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  raw: string;
}

/**
 * Provider-agnostic interface — swap Gemini for Claude/OpenAI or a
 * nutrition-DB lookup (Phase 2) by writing another implementation.
 */
export interface CalorieEstimator {
  estimate(image: Buffer, mimeType: string, timing?: Timing): Promise<EstimateResult>;
}

export function totalKcal(estimate: CalorieEstimate): number {
  return Math.round(estimate.items.reduce((sum, item) => sum + item.kcal, 0));
}

/** Validates the model's JSON so a malformed answer never reaches the user or DB. */
export function parseEstimate(text: string): CalorieEstimate {
  const data: unknown = JSON.parse(text);
  if (typeof data !== 'object' || data === null) throw new Error('Estimate is not an object');
  const obj = data as Record<string, unknown>;
  if (!IMAGE_TYPES.includes(obj.image_type as ImageType)) throw new Error('image_type missing or invalid');
  const image_type = obj.image_type as ImageType;
  if (typeof obj.is_food !== 'boolean') throw new Error('is_food missing');
  if (!Array.isArray(obj.items)) throw new Error('items missing');

  const items: FoodItem[] = obj.items.map((raw, i) => {
    const it = raw as Record<string, unknown>;
    const ok =
      typeof it.name_th === 'string' &&
      typeof it.grams === 'number' && it.grams >= 0 &&
      typeof it.kcal === 'number' && it.kcal >= 0 &&
      typeof it.confidence === 'number';
    if (!ok) throw new Error(`items[${i}] has an invalid shape`);
    return {
      name_th: it.name_th as string,
      grams: Math.round(it.grams as number),
      kcal: Math.round(it.kcal as number),
      confidence: Math.min(1, Math.max(0, it.confidence as number)),
    };
  });

  // only real photos get calories, whatever the model put in items
  const countable = obj.is_food && image_type === 'real_photo';
  return { image_type, is_food: obj.is_food, items: countable ? items : [] };
}
