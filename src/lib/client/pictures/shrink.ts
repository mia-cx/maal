import {
	MAX_PICTURE_BYTES,
	PICTURE_MAX_SIDE,
	pictureType,
	withoutJpegMetadata
} from '$lib/domain/pictures.js';
import * as m from '$lib/paraglide/messages';
import { ReadableError } from '$lib/readable-error.js';

/** A photo Maal can't use. The person can choose another one, so it is no error for Sentry. */
export class PictureError extends ReadableError {}

/** Reading a larger file can take all the memory a phone gives a page. Cameras stay well below it. */
const MAX_PHOTO_MEGABYTES = 50;

/** Tried in turn, until the picture is small enough. */
const QUALITIES = [0.8, 0.6, 0.4] as const;

/** Safari has no WebP encoder and answers with a PNG, so it gets a JPEG instead. */
const encode = async (canvas: OffscreenCanvas, quality: number): Promise<Blob> => {
	const webp = await canvas.convertToBlob({ type: 'image/webp', quality });
	if (webp.type === 'image/webp') return webp;
	const context = canvas.getContext('2d')!;
	context.globalCompositeOperation = 'destination-over';
	context.fillStyle = 'white';
	context.fillRect(0, 0, canvas.width, canvas.height);
	const jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality });
	return new Blob([withoutJpegMetadata(new Uint8Array(await jpeg.arrayBuffer()))], {
		type: 'image/jpeg'
	});
};

/**
 * Draws a photo again at the size Maal stores. The drawing is upright and holds only pixels, so the
 * location and everything else a camera wrote into the file is gone.
 */
export const shrinkPicture = async (file: Blob): Promise<Blob> => {
	if (file.size > MAX_PHOTO_MEGABYTES * 1_000_000) {
		throw new PictureError(m.menu_picture_too_large({ size: MAX_PHOTO_MEGABYTES }));
	}
	const bitmap = await createImageBitmap(file).catch(() => {
		throw new PictureError(m.menu_picture_unreadable());
	});
	try {
		const scale = Math.min(1, PICTURE_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
		const canvas = new OffscreenCanvas(
			Math.max(1, Math.round(bitmap.width * scale)),
			Math.max(1, Math.round(bitmap.height * scale))
		);
		const context = canvas.getContext('2d')!;
		context.imageSmoothingQuality = 'high';
		context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		for (const quality of QUALITIES) {
			const picture = await encode(canvas, quality);
			if (picture.size > MAX_PICTURE_BYTES) continue;
			if (pictureType(new Uint8Array(await picture.arrayBuffer())) === picture.type) return picture;
		}
		throw new PictureError(m.menu_picture_unreadable());
	} finally {
		bitmap.close();
	}
};
