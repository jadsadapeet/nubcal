import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type { Timing } from '../timing.js';
import { type CalorieEstimator, type EstimateResult, parseEstimate } from './types.js';

const PROMPT = `คุณเป็นนักโภชนาการ วิเคราะห์รูปอาหารนี้
- image_type: ประเภทของรูป (ไม่ต้องพยายามตัดสินว่ารูปสร้างจาก AI หรือไม่)
  - real_photo: รูปถ่ายจริงจากกล้อง
  - illustration: การ์ตูน ภาพวาด 3D render
  - screenshot_or_stock: แคปหน้าจอ ภาพเมนู ภาพสต็อก พื้นใส มี watermark หรือตัวหนังสือซ้อนบนรูป
- ถ้า image_type ไม่ใช่ real_photo ให้ items = [] ไม่ต้องประมาณแคลอรี่
- ถ้าไม่ใช่อาหาร ให้ is_food = false และ items = []
- แยกอาหารแต่ละอย่างในรูปเป็น item (เช่น ข้าว กับข้าว เครื่องดื่ม)
- name_th: ชื่อเมนูภาษาไทยที่คนไทยเรียกทั่วไป
- grams: ประมาณน้ำหนักที่กินได้ เทียบกับขนาดจาน/ช้อน/ภาชนะในรูป
- kcal: พลังงานโดยประมาณ รวมน้ำมัน น้ำตาล กะทิ ที่มักใช้ในการปรุงเมนูนั้นด้วย
- confidence: ความมั่นใจ 0 ถึง 1 (รูปไม่ชัดหรือมีของถูกบังให้ลดลง)
ตอบเป็น JSON ตาม schema เท่านั้น`;

const responseSchema = {
  type: Type.OBJECT,
  properties: {
    image_type: { type: Type.STRING, format: 'enum', enum: ['real_photo', 'illustration', 'screenshot_or_stock'] },
    is_food: { type: Type.BOOLEAN },
    items: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          name_th: { type: Type.STRING },
          grams: { type: Type.NUMBER },
          kcal: { type: Type.NUMBER },
          confidence: { type: Type.NUMBER },
        },
        required: ['name_th', 'grams', 'kcal', 'confidence'],
      },
    },
  },
  required: ['image_type', 'is_food', 'items'],
  // classify the image before estimating anything
  propertyOrdering: ['image_type', 'is_food', 'items'],
};

const status = (err: unknown) => (err as { status?: number }).status;

// 503 = model overloaded: temporary, worth one retry on the same model
const isOverloaded = (err: unknown) => status(err) === 503;

// 429 = quota exhausted for this model: retrying just burns quota, skip to the next model
const isQuotaExceeded = (err: unknown) => status(err) === 429;

function isTimeout(err: unknown): boolean {
  const name = (err as { name?: string }).name;
  return name === 'TimeoutError' || name === 'AbortError';
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// a hung request would otherwise leave the user waiting forever with no reply
const REQUEST_TIMEOUT_MS = 20_000;

// Gemini 3 thinking can't be fully turned off; MINIMAL is the lowest ("near-off") level.
// Some models don't accept MINIMAL (400), so they get their own lowest supported level.
// https://ai.google.dev/gemini-api/docs/thinking
const LOWEST_THINKING_LEVEL: Record<string, ThinkingLevel> = {
  'gemini-3.8-flash': ThinkingLevel.LOW,
};
const thinkingLevelFor = (model: string) => LOWEST_THINKING_LEVEL[model] ?? ThinkingLevel.MINIMAL;

const shortName = (model: string) => model.replace(/^gemini-/, '');

export class GeminiEstimator implements CalorieEstimator {
  private readonly ai: GoogleGenAI;
  private readonly models: string[];

  constructor(apiKey: string, model: string, fallbackModels: string[] = []) {
    this.ai = new GoogleGenAI({ apiKey });
    this.models = [model, ...fallbackModels.filter((m) => m !== model)];
  }

  async estimate(image: Buffer, mimeType: string, timing?: Timing): Promise<EstimateResult> {
    let lastError: unknown;
    for (const model of this.models) {
      // on 503 try each model twice (short backoff) before moving to the next one
      for (let attempt = 0; attempt < 2; attempt++) {
        const label = `gemini[${shortName(model)}]`;
        const started = Date.now();
        try {
          const result = await this.estimateWith(model, image, mimeType);
          timing?.record(label, Date.now() - started);
          return result;
        } catch (err) {
          const s = status(err);
          timing?.record(label, Date.now() - started, isTimeout(err) ? 'timeout' : s ? String(s) : 'error');
          if (isTimeout(err)) {
            // a slow model is unlikely to be faster on retry; go straight to the next one
            lastError = err;
            console.warn(`gemini ${model} timed out after ${REQUEST_TIMEOUT_MS}ms`);
            break;
          }
          if (isQuotaExceeded(err)) {
            lastError = err;
            console.warn(`gemini ${model} quota exceeded (429), skipping`);
            break;
          }
          if (!isOverloaded(err)) throw err;
          lastError = err;
          console.warn(`gemini ${model} unavailable (attempt ${attempt + 1})`);
          if (attempt === 0) await sleep(1500);
        }
      }
    }
    throw lastError;
  }

  private async estimateWith(model: string, image: Buffer, mimeType: string): Promise<EstimateResult> {
    const response = await this.ai.models.generateContent({
      model,
      contents: [
        {
          role: 'user',
          parts: [
            { inlineData: { mimeType, data: image.toString('base64') } },
            { text: PROMPT },
          ],
        },
      ],
      config: {
        responseMimeType: 'application/json',
        responseSchema,
        // default thinking adds seconds per photo and blows past the timeout under load
        thinkingConfig: { thinkingLevel: thinkingLevelFor(model) },
        abortSignal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        temperature: 0.2, // lower = more consistent numbers for the same photo
      },
    });

    const raw = response.text ?? '';
    return {
      estimate: parseEstimate(raw),
      model,
      inputTokens: response.usageMetadata?.promptTokenCount,
      outputTokens: response.usageMetadata?.candidatesTokenCount,
      raw,
    };
  }
}
