import sharp from 'sharp';

/** Longest side in px. Plenty for portion estimates, and keeps LLM input tokens and upload size low. */
export const MAX_SIDE = 1024;
const JPEG_QUALITY = 80;

export interface PreparedImage {
  data: Buffer;
  mimeType: string;
}

/**
 * Shrinks a photo before it goes to the LLM: applies EXIF rotation, fits it
 * inside MAX_SIDE x MAX_SIDE (never upscales), and re-encodes as JPEG.
 * Falls back to the original bytes if sharp can't read the image.
 */
export async function prepareImage(input: Buffer, mimeType: string): Promise<PreparedImage> {
  try {
    const data = await sharp(input)
      .rotate()
      .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: JPEG_QUALITY, mozjpeg: true })
      .toBuffer();
    return { data, mimeType: 'image/jpeg' };
  } catch (err) {
    console.warn('image resize failed, sending original', err);
    return { data: input, mimeType };
  }
}
