import type { messagingApi } from '@line/bot-sdk';
import { type CalorieEstimate, totalKcal } from '../calorie/types.js';
import type { DaySummary } from '../db/meals.js';

type Message = messagingApi.Message;
type QuickReply = messagingApi.QuickReply;

export const TODAY_COMMAND = 'สรุปวันนี้';
export const SEND_PHOTO_COMMAND = 'ส่งรูป';

function correctionQuickReply(mealId: string): QuickReply {
  const postback = (label: string, data: string): messagingApi.QuickReplyItem => ({
    type: 'action',
    action: { type: 'postback', label, data, displayText: label },
  });
  return {
    items: [
      postback('จานเล็กกว่านี้', `action=adjust&meal=${mealId}&factor=0.75`),
      postback('จานใหญ่กว่านี้', `action=adjust&meal=${mealId}&factor=1.25`),
      postback('ไม่ใช่เมนูนี้', `action=wrong&meal=${mealId}`),
      { type: 'action', action: { type: 'message', label: TODAY_COMMAND, text: TODAY_COMMAND } },
    ],
  };
}

export function estimateMessage(estimate: CalorieEstimate, mealId: string): Message {
  const total = totalKcal(estimate);
  const lowConfidence = estimate.items.some((i) => i.confidence < 0.5);

  const rows: messagingApi.FlexComponent[] = estimate.items.map((item) => ({
    type: 'box',
    layout: 'horizontal',
    contents: [
      { type: 'text', text: item.name_th, size: 'sm', flex: 5, wrap: true },
      { type: 'text', text: `${item.grams} g`, size: 'sm', color: '#888888', flex: 2, align: 'end' },
      { type: 'text', text: `${item.kcal} kcal`, size: 'sm', flex: 3, align: 'end' },
    ],
  }));

  const footerNote = lowConfidence
    ? 'ค่าประมาณจากรูป มีบางรายการที่ AI ไม่ค่อยมั่นใจ แก้ได้จากปุ่มด้านล่าง'
    : 'ค่าประมาณจากรูป อาจคลาดเคลื่อน แก้ได้จากปุ่มด้านล่าง';

  return {
    type: 'flex',
    altText: `ประมาณ ${total} kcal`,
    contents: {
      type: 'bubble',
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'md',
        contents: [
          { type: 'text', text: 'ผลประมาณแคลอรี่', weight: 'bold', size: 'md' },
          { type: 'separator' },
          ...rows,
          { type: 'separator' },
          {
            type: 'box',
            layout: 'horizontal',
            contents: [
              { type: 'text', text: 'รวม', weight: 'bold', flex: 5 },
              { type: 'text', text: `${total} kcal`, weight: 'bold', align: 'end', flex: 5 },
            ],
          },
          { type: 'text', text: footerNote, size: 'xxs', color: '#999999', wrap: true },
        ],
      },
    },
    quickReply: correctionQuickReply(mealId),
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
