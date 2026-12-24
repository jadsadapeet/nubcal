import { createClient } from '@supabase/supabase-js';
import { config } from '../config.js';
import { type EstimateResult, totalKcal } from '../calorie/types.js';

const supabase = createClient(config.supabase.url, config.supabase.serviceRoleKey, {
  auth: { persistSession: false },
});

const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;

export async function saveMeal(lineUserId: string, result: EstimateResult): Promise<string> {
  const { data, error } = await supabase
    .from('meal_logs')
    .insert({
      line_user_id: lineUserId,
      items: result.estimate.items,
      estimated_kcal: totalKcal(result.estimate),
      model: result.model,
      input_tokens: result.inputTokens ?? null,
      output_tokens: result.outputTokens ?? null,
      raw_response: result.raw,
    })
    .select('id')
    .single();
  if (error) throw error;
  return data.id as string;
}

/**
 * Scales the AI estimate (e.g. 0.75 = smaller portion, 1 = confirmed as is). Also clears is_wrong_dish: the
 * card's buttons stay on screen, so the last press wins and the meal counts again.
 * Scoped to the owner so one user can't edit another's meal.
 */
export async function adjustMeal(lineUserId: string, mealId: string, factor: number): Promise<number | null> {
  const { data, error } = await supabase
    .from('meal_logs')
    .select('estimated_kcal')
    .eq('id', mealId)
    .eq('line_user_id', lineUserId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;

  const corrected = Math.round(data.estimated_kcal * factor);
  const { error: updateError } = await supabase
    .from('meal_logs')
    .update({ corrected_kcal: corrected, is_wrong_dish: false })
    .eq('id', mealId)
    .eq('line_user_id', lineUserId);
  if (updateError) throw updateError;
  return corrected;
}

export async function markWrongDish(lineUserId: string, mealId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from('meal_logs')
    .update({ is_wrong_dish: true })
    .eq('id', mealId)
    .eq('line_user_id', lineUserId)
    .select('id');
  if (error) throw error;
  return (data?.length ?? 0) > 0;
}

export interface DaySummary {
  meals: number;
  kcal: number;
}

/** Sums today's meals in Asia/Bangkok time; a user's correction wins over the AI estimate. */
export async function todaySummary(lineUserId: string, now = new Date()): Promise<DaySummary> {
  const bangkokNow = new Date(now.getTime() + BANGKOK_OFFSET_MS);
  const startOfDayUtc = new Date(
    Date.UTC(bangkokNow.getUTCFullYear(), bangkokNow.getUTCMonth(), bangkokNow.getUTCDate()) - BANGKOK_OFFSET_MS,
  );

  const { data, error } = await supabase
    .from('meal_logs')
    .select('estimated_kcal, corrected_kcal, is_wrong_dish')
    .eq('line_user_id', lineUserId)
    .gte('created_at', startOfDayUtc.toISOString());
  if (error) throw error;

  type Row = { estimated_kcal: number; corrected_kcal: number | null; is_wrong_dish: boolean };
  const counted = ((data ?? []) as Row[]).filter((m) => !m.is_wrong_dish);
  return {
    meals: counted.length,
    kcal: counted.reduce((sum, m) => sum + (m.corrected_kcal ?? m.estimated_kcal), 0),
  };
}
