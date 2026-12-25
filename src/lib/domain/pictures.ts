/**
 * An uploaded picture. A recipe or meal holds its address in `imageUrl`, and the bytes live apart:
 * on the device in the `pictures` store, and with a subscription in R2. A picture never changes, so
 * a new upload gets a new ID.
 */
export const PICTURE_SCHEME = 'maal-image:';

/** The longest side an upload is stored with. */
export const PICTURE_MAX_SIDE = 1_600;
export const MAX_PICTURE_BYTES = 3 * 1024 * 1024;
/** How many pictures of one person the server keeps. */
export const MAX_PICTURES_PER_PERSON = 1_000;

export type PictureType = 'image/webp' | 'image/jpeg';

const PICTURE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export const isPictureId = (value: string): boolean => PICTURE_ID.test(value);
export const pictureAddress = (id: string): string => `${PICTURE_SCHEME}${id}`;

/** The ID of the uploaded picture an `imageUrl` names, if it names one. */
export const uploadedPictureId = (image: unknown): string | undefined => {
	if (typeof image !== 'string' || !image.startsWith(PICTURE_SCHEME)) return;
	const id = image.slice(PICTURE_SCHEME.length);
	return isPictureId(id) ? id : undefined;
};

interface Section {
	/** A WebP chunk name or a JPEG marker. */
	readonly kind: string | number;
	readonly start: number;
	readonly end: number;
}

const ascii = (bytes: Uint8Array, start: number, length: number): string =>
	String.fromCharCode(...bytes.subarray(start, start + length));

/** The chunks of a complete WebP file, or null when the bytes are not one. */
const webpChunks = (bytes: Uint8Array): Section[] | null => {
	if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WEBP') return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (view.getUint32(4, true) + 8 !== bytes.byteLength) return null;
	const chunks: Section[] = [];
	let start = 12;
	while (start + 8 <= bytes.byteLength) {
		const size = view.getUint32(start + 4, true);
		const end = start + 8 + size + (size % 2);
		if (end > bytes.byteLength) return null;
		chunks.push({ kind: ascii(bytes, start, 4), start, end });
		start = end;
	}
	return chunks.some(({ kind }) => kind === 'VP8 ' || kind === 'VP8L') ? chunks : null;
};

const JPEG_START_OF_SCAN = 0xda;

/** The segments before a JPEG's image data, or null when the bytes are not a JPEG. */
const jpegSegments = (bytes: Uint8Array): Section[] | null => {
	if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
	const segments: Section[] = [];
	let start = 2;
	while (start + 4 <= bytes.byteLength && bytes[start] === 0xff) {
		const kind = bytes[start + 1]!;
		if (kind === JPEG_START_OF_SCAN) return segments;
		const end = start + 2 + bytes[start + 2]! * 256 + bytes[start + 3]!;
		if (end > bytes.byteLength || end < start + 4) return null;
		segments.push({ kind, start, end });
		start = end;
	}
	return null;
};

/** Everything but the image itself: EXIF, XMP, IPTC, comments, and vendor data can hold a location. */
const isWebpMetadata = ({ kind }: Section): boolean =>
	!['VP8X', 'VP8 ', 'VP8L', 'ALPH', 'ICCP'].includes(String(kind));
const JPEG_COMMENT = 0xfe;
const isJpegMetadata = ({ kind }: Section): boolean =>
	kind === JPEG_COMMENT ||
	// Application segments, except JFIF (0), the colour profile (2), and Adobe's colour transform (14).
	(Number(kind) >= 0xe0 && Number(kind) <= 0xef && ![0xe0, 0xe2, 0xee].includes(Number(kind)));

/** The type of a picture Maal can store: a WebP or JPEG without metadata. Null for anything else. */
export const pictureType = (bytes: Uint8Array): PictureType | null => {
	const chunks = webpChunks(bytes);
	if (chunks) return chunks.some(isWebpMetadata) ? null : 'image/webp';
	const segments = jpegSegments(bytes);
	return segments && !segments.some(isJpegMetadata) ? 'image/jpeg' : null;
};

/** Safari's own JPEG encoder adds an EXIF segment, so it is cut out again. */
export const withoutJpegMetadata = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => {
	const removed = (jpegSegments(bytes) ?? []).filter(isJpegMetadata);
	const kept = new Uint8Array(
		bytes.byteLength - removed.reduce((total, { start, end }) => total + end - start, 0)
	);
	let from = 0;
	let to = 0;
	for (const { start, end } of [...removed, { start: bytes.byteLength, end: bytes.byteLength }]) {
		kept.set(bytes.subarray(from, start), to);
		to += start - from;
		from = end;
	}
	return kept;
};
