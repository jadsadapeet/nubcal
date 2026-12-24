import { messagingApi, type webhook } from '@line/bot-sdk';
import type { Readable } from 'node:stream';
import { config } from '../config.js';
import type { CalorieEstimator } from '../calorie/types.js';
import { adjustMeal, markWrongDish, saveMeal, todaySummary } from '../db/meals.js';
import { prepareImage } from '../image/resize.js';
import { Timing } from '../timing.js';
import * as msg from './messages.js';

const client = new messagingApi.MessagingApiClient({ channelAccessToken: config.line.channelAccessToken });
const blobClient = new messagingApi.MessagingApiBlobClient({ channelAccessToken: config.line.channelAccessToken });

async function streamToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/** Reply is free but the token expires quickly; if it fails, fall back to push (counts against the OA quota). */
async function send(replyToken: string | undefined, userId: string, messages: messagingApi.Message[]): Promise<void> {
  if (replyToken) {
    try {
      await client.replyMessage({ replyToken, messages });
      return;
    } catch (err) {
      console.warn('reply failed, falling back to push', err);
    }
  }
  await client.pushMessage({ to: userId, messages });
}

async function handleImage(event: webhook.MessageEvent, userId: string, estimator: CalorieEstimator): Promise<void> {
  await client.showLoadingAnimation({ chatId: userId, loadingSeconds: 20 }).catch(() => undefined);

  const timing = new Timing();
  try {
    const original = await timing.step('download', async () =>
      streamToBuffer(await blobClient.getMessageContent(event.message.id)),
    );
    const image = await timing.step('resize', () => prepareImage(original, 'image/jpeg')); // LINE delivers photos as JPEG
    const result = await estimator.estimate(image.data, image.mimeType, timing);
    const { image_type, is_food, items } = result.estimate;
    // image_type is logged every time to spot real photos that get rejected by mistake
    console.log(`estimate via ${result.model}: image_type=${image_type} is_food=${is_food} items=${items.length}`);

    if (image_type !== 'real_photo') {
      await timing.step('reply', () => send(event.replyToken, userId, [msg.NOT_REAL_PHOTO]));
      return;
    }

    if (!result.estimate.is_food || result.estimate.items.length === 0) {
      await timing.step('reply', () => send(event.replyToken, userId, [msg.NOT_FOOD]));
      return;
    }

    const mealId = await timing.step('db', () => saveMeal(userId, result));
    // the card still goes out if today's total can't be loaded
    const today = await timing.step('today', () => todaySummary(userId)).catch((err: unknown) => {
      console.warn('today summary failed', err);
      return undefined;
    });
    await timing.step('reply', () => send(event.replyToken, userId, [msg.estimateMessage(result.estimate, mealId, today)]));
  } catch (err) {
    console.error('image handling failed', err);
    await timing.step('reply', () => send(event.replyToken, userId, [msg.FAILED]));
  } finally {
    console.log(timing.summary());
  }
}

async function handlePostback(event: webhook.PostbackEvent, userId: string): Promise<void> {
  const params = new URLSearchParams(event.postback.data);
  const mealId = params.get('meal');
  if (!mealId) return;

  if (params.get('action') === 'adjust') {
    const factor = Number(params.get('factor'));
    if (!Number.isFinite(factor) || factor <= 0 || factor > 3) return;
    const corrected = await adjustMeal(userId, mealId, factor);
    const reply = corrected === null ? msg.FAILED : msg.text(`แก้เป็นประมาณ ${corrected} kcal แล้ว`);
    await send(event.replyToken, userId, [reply]);
  } else if (params.get('action') === 'confirm') {
    // corrected_kcal = estimated_kcal marks a meal the user confirmed; null means they never answered
    const confirmed = await adjustMeal(userId, mealId, 1);
    const reply = confirmed === null ? msg.FAILED : msg.text(`บันทึกแล้ว มื้อนี้ ${confirmed} kcal`);
    await send(event.replyToken, userId, [reply]);
  } else if (params.get('action') === 'wrong') {
    const ok = await markWrongDish(userId, mealId);
    const reply = ok ? msg.text('ไม่นับมื้อนี้แล้ว ลองถ่ายใหม่ให้เห็นอาหารชัดขึ้นได้นะ') : msg.FAILED;
    await send(event.replyToken, userId, [reply]);
  }
}

export async function handleEvent(event: webhook.Event, estimator: CalorieEstimator): Promise<void> {
  // Phase 1 handles 1:1 chats only; groups/rooms are ignored.
  if (event.source?.type !== 'user' || !event.source.userId) return;
  const userId = event.source.userId;

  if (event.type === 'message') {
    const message = event.message;
    if (message.type === 'image') {
      await handleImage(event, userId, estimator);
    } else if (message.type === 'text' && message.text.trim() === msg.TODAY_COMMAND) {
      await send(event.replyToken, userId, [msg.summaryMessage(await todaySummary(userId))]);
    } else if (message.type === 'text' && message.text.trim() === msg.SEND_PHOTO_COMMAND) {
      await send(event.replyToken, userId, [msg.SEND_PHOTO]);
    } else {
      await send(event.replyToken, userId, [msg.HELP]);
    }
  } else if (event.type === 'postback') {
    await handlePostback(event, userId);
  } else if (event.type === 'follow') {
    await send(event.replyToken, userId, [msg.HELP]);
  }
}
