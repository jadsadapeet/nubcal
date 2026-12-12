import 'dotenv/config';
import { parseFallbackModels } from './calorie/models.js';

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing environment variable: ${name}`);
  }
  return value;
}

// No default: an alias like gemini-flash-latest can silently move to a model the free tier doesn't cover.
const geminiModel = required('GEMINI_MODEL').trim();
if (!geminiModel) throw new Error('Missing environment variable: GEMINI_MODEL');

export const config = {
  port: Number(process.env.PORT ?? 8080),
  line: {
    channelSecret: required('LINE_CHANNEL_SECRET'),
    channelAccessToken: required('LINE_CHANNEL_ACCESS_TOKEN'),
  },
  gemini: {
    apiKey: required('GEMINI_API_KEY'),
    model: geminiModel,
    // comma-separated, tried in order when the main model is overloaded
    fallbackModels: parseFallbackModels(geminiModel, process.env.GEMINI_FALLBACK_MODELS),
  },
  supabase: {
    url: required('SUPABASE_URL'),
    serviceRoleKey: required('SUPABASE_SERVICE_ROLE_KEY'),
  },
} as const;
