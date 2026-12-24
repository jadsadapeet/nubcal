import type { messagingApi } from '@line/bot-sdk';
import { type CalorieEstimate, totalKcal } from '../calorie/types.js';
import type { DaySummary } from '../db/meals.js';

type Message = messagingApi.Message;

export const TODAY_COMMAND = 'สรุปวันนี้';
export const SEND_PHOTO_COMMAND = 'ส่งรูป';

/** Colours of the "น้องแคล" (tiffin-box mascot) theme; the LINE OA images use the same ones. */
const INK = '#3B1030';
const MUTED = '#7A4E6D';
const BUTTER = '#FFE08A';
const BLUSH = '#FFE3EC';
const TEAL = '#14A08D';

/**
 * public/nongcal.png is served by Vercel. LINE needs an absolute https URL, so the mascot
 * is left out when there is no production domain (local dev).
 */
function mascotUrl(): string | undefined {
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  return host ? `https://${host}/nongcal.png` : undefined;
}

function cardButton(label: string, data: string, primary = false): messagingApi.FlexBox {
  return {
    type: 'box',
    layout: 'vertical',
    flex: 1,
    paddingAll: '10px',
    cornerRadius: '22px',
    borderWidth: '2px',
    borderColor: INK,
    backgroundColor: primary ? TEAL : '#FFFFFF',
    action: { type: 'postback', label, data, displayText: label },
    contents: [
      { type: 'text', text: label, size: 'sm', align: 'center', color: INK, weight: primary ? 'bold' : 'regular', adjustMode: 'shrink-to-fit' },
    ],
  };
}

/** `today` includes this meal; leave it out if it could not be loaded and the card skips that strip. */
export function estimateMessage(estimate: CalorieEstimate, mealId: string, today?: DaySummary): Message {
  const total = totalKcal(estimate);
  const lowConfidence = estimate.items.some((i) => i.confidence < 0.5);
  const mascot = mascotUrl();

  const headerContents: messagingApi.FlexComponent[] = [
    {
      type: 'box',
      layout: 'vertical',
      flex: 1,
      justifyContent: 'center',
      contents: [
        { type: 'text', text: 'มื้อนี้ประมาณ', size: 'sm', color: INK },
        {
          type: 'box',
          layout: 'baseline',
          spacing: 'sm',
          contents: [
            { type: 'text', text: total.toLocaleString('en-US'), size: '3xl', weight: 'bold', color: INK, flex: 0 },
            { type: 'text', text: 'kcal', size: 'md', color: INK, flex: 0 },
          ],
        },
      ],
    },
  ];
  if (mascot) {
    headerContents.unshift({ type: 'image', url: mascot, size: '72px', aspectRatio: '1:1', aspectMode: 'fit', flex: 0 });
  }

  const bodyContents: messagingApi.FlexComponent[] = estimate.items.map((item) => ({
    type: 'box',
    layout: 'horizontal',
    contents: [
      { type: 'text', text: item.name_th, size: 'sm', color: INK, flex: 5, wrap: true },
      { type: 'text', text: `${item.grams} g`, size: 'sm', color: MUTED, flex: 2, align: 'end' },
      { type: 'text', text: item.kcal.toLocaleString('en-US'), size: 'sm', color: INK, weight: 'bold', flex: 2, align: 'end' },
    ],
  }));
  if (today) {
    bodyContents.push({
      type: 'box',
      layout: 'horizontal',
      backgroundColor: BLUSH,
      cornerRadius: '12px',
      paddingAll: '10px',
      contents: [
        { type: 'text', text: `วันนี้ ${today.meals} มื้อ`, size: 'sm', color: INK, flex: 1 },
        { type: 'text', text: `${today.kcal.toLocaleString('en-US')} kcal`, size: 'sm', color: INK, weight: 'bold', align: 'end', flex: 1 },
      ],
    });
  }
  bodyContents.push({
    type: 'text',
    text: lowConfidence
      ? 'ค่าประมาณจากรูป มีบางรายการที่ AI ไม่ค่อยมั่นใจ แก้ได้จากปุ่มด้านล่าง'
      : 'ค่าประมาณจากรูป อาจคลาดเคลื่อน แก้ได้จากปุ่มด้านล่าง',
    size: 'xs',
    color: MUTED,
    wrap: true,
  });

  return {
    type: 'flex',
    altText: `ประมาณ ${total} kcal`,
    contents: {
      type: 'bubble',
      header: { type: 'box', layout: 'horizontal', spacing: 'lg', paddingAll: '16px', backgroundColor: BUTTER, contents: headerContents },
      body: { type: 'box', layout: 'vertical', spacing: 'md', paddingAll: '16px', contents: bodyContents },
      footer: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        paddingAll: '16px',
        paddingTop: '0px',
        contents: [
          {
            type: 'box',
            layout: 'horizontal',
            spacing: 'sm',
            contents: [
              cardButton('ใช่เลย', `action=confirm&meal=${mealId}`, true),
              cardButton('ไม่ใช่เมนูนี้', `action=wrong&meal=${mealId}`),
            ],
          },
          {
            type: 'box',
            layout: 'horizontal',
            spacing: 'sm',
            contents: [
              cardButton('จานเล็กกว่านี้', `action=adjust&meal=${mealId}&factor=0.75`),
              cardButton('จานใหญ่กว่านี้', `action=adjust&meal=${mealId}&factor=1.25`),
            ],
          },
        ],
      },
    },
    quickReply: {
      items: [{ type: 'action', action: { type: 'message', label: TODAY_COMMAND, text: TODAY_COMMAND } }],
    },
  };
}

export function text(textValue: string): Message {
  return { type: 'text', text: textValue };
}

export function summaryMessage(summary: DaySummary): Message {
  if (summary.meals === 0) return text('วันนี้ยังไม่มีบันทึก ส่งรูปอาหารมาได้เลย');
  return text(`สรุปวันนี้: ${summary.meals} มื้อ รวมประมาณ ${summary.kcal} kcal`);
}

export const SEND_PHOTO: Message = {
  type: 'text',
  text: 'ถ่ายรูปอาหาร หรือเลือกจากอัลบั้มได้เลย',
  quickReply: {
    items: [
      { type: 'action', action: { type: 'camera', label: 'ถ่ายรูป' } },
      { type: 'action', action: { type: 'cameraRoll', label: 'เลือกจากอัลบั้ม' } },
    ],
  },
};

export const HELP = text(`ส่งรูปอาหารมาได้เลย เดี๋ยวประมาณแคลให้\nพิมพ์ "${TODAY_COMMAND}" เพื่อดูยอดรวมของวันนี้`);
export const NOT_FOOD = text('รูปนี้ดูไม่เหมือนอาหาร ลองถ่ายใหม่ให้เห็นจานชัด ๆ นะ');
export const NOT_REAL_PHOTO = text('รองรับเฉพาะรูปถ่ายอาหารจริงที่คุณกำลังจะกิน ลองถ่ายใหม่ได้เลย');
export const FAILED = text('ขออภัย วิเคราะห์รูปไม่สำเร็จ ลองส่งใหม่อีกครั้ง');
