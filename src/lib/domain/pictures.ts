/**
 * An uploaded picture. A recipe or meal holds its address in `imageUrl`, and the bytes live apart:
 * on the device in the `pictures` store, and with a subscription in R2. A picture never changes, so
 * a new upload gets a new ID (`newPictureId`).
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

const MARKER_OF_VERSION_7 = 0x70;
const MARKER_OF_UUID_VARIANT = 0x80;

/**
 * The ID of a picture `ownerUserId` adds: a UUIDv7 with the time, and in place of its 74 random bits
 * a hash of the owner and the bytes. So an ID names one file of one person. Whoever learns it can't
 * put another file under it or claim it as theirs.
 */
export const newPictureId = async (
	ownerUserId: string,
	bytes: ArrayBuffer,
	addedAt = Date.now()
): Promise<string> => {
	const owner = new TextEncoder().encode(`${ownerUserId}\0`);
	const signed = new Uint8Array(owner.byteLength + bytes.byteLength);
	signed.set(owner);
	signed.set(new Uint8Array(bytes), owner.byteLength);
	const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', signed)).slice(0, 10);
	hash[0] = (hash[0]! & 0x0f) | MARKER_OF_VERSION_7;
	hash[2] = (hash[2]! & 0x3f) | MARKER_OF_UUID_VARIANT;
	const hex = [...hash].map((byte) => byte.toString(16).padStart(2, '0')).join('');
	return (addedAt.toString(16).padStart(12, '0') + hex).replace(
		/^(.{8})(.{4})(.{4})(.{4})(.{12})$/,
		'$1-$2-$3-$4-$5'
	);
};

/** Whether `ownerUserId` added the picture `id` with exactly these bytes. */
export const isPictureOf = async (
	id: string,
	ownerUserId: string,
	bytes: ArrayBuffer
): Promise<boolean> => {
	const addedAt = Number.parseInt(id.replace('-', '').slice(0, 12), 16);
	return isPictureId(id) && id === (await newPictureId(ownerUserId, bytes, addedAt));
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
	const hasImage = chunks.some(({ kind }) => kind === 'VP8 ' || kind === 'VP8L');
	return hasImage && start === bytes.byteLength ? chunks : null;
};

const JPEG_START_OF_SCAN = 0xda;
const JPEG_END_OF_IMAGE = 0xd9;
/** Not a JPEG marker: whatever a file holds after its image. */
const TRAILER = 'trailer';

/** Where a scan's image data ends: at the first marker that is not part of the data. */
const jpegScanEnd = (bytes: Uint8Array, dataStart: number): number => {
	let at = bytes.indexOf(0xff, dataStart);
	while (at !== -1) {
		const next = bytes[at + 1]!;
		const isImageData = next === 0 || next === 0xff || (next >= 0xd0 && next <= 0xd7);
		if (!isImageData) return at;
		at = bytes.indexOf(0xff, at + 1);
	}
	return bytes.byteLength;
};

/**
 * The segments of a complete JPEG, or null when the bytes are not one. It walks past the image data
 * too, because a file can hold more segments after it.
 */
const jpegSegments = (bytes: Uint8Array): Section[] | null => {
	if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
	const segments: Section[] = [];
	let start = 2;
	while (start + 2 <= bytes.byteLength && bytes[start] === 0xff) {
		const kind = bytes[start + 1]!;
		if (kind === JPEG_END_OF_IMAGE) {
			if (!segments.some((segment) => segment.kind === JPEG_START_OF_SCAN)) return null;
			const trailer = { kind: TRAILER, start: start + 2, end: bytes.byteLength };
			return trailer.start === trailer.end ? segments : [...segments, trailer];
		}
		if (start + 4 > bytes.byteLength) return null;
		const headerEnd = start + 2 + bytes[start + 2]! * 256 + bytes[start + 3]!;
		if (headerEnd > bytes.byteLength || headerEnd < start + 4) return null;
		const end = kind === JPEG_START_OF_SCAN ? jpegScanEnd(bytes, headerEnd) : headerEnd;
		segments.push({ kind, start, end });
		start = end;
	}
	return null;
};

/** Everything but the image itself: EXIF, XMP, IPTC, comments, and vendor data can hold a location. */
const isWebpMetadata = ({ kind }: Section): boolean =>
	!['VP8X', 'VP8 ', 'VP8L', 'ALPH', 'ICCP'].includes(String(kind));
const isJpegMetadata = ({ kind }: Section): boolean =>
	typeof kind === 'string' ||
	// The image itself (C0 to DF), JFIF (E0), the colour profile (E2), and Adobe's colour transform (EE).
	!((kind >= 0xc0 && kind <= 0xdf) || [0xe0, 0xe2, 0xee].includes(kind));

const littleEndian = (bytes: Uint8Array, start: number, length: number): number =>
	bytes.subarray(start, start + length).reduceRight((total, byte) => total * 256 + byte, 0);

/** The width and height a WebP chunk gives, if it gives them. */
const webpSides = (bytes: Uint8Array, { kind, start }: Section): number[] => {
	const data = start + 8;
	switch (kind) {
		case 'VP8X':
			return [littleEndian(bytes, data + 4, 3) + 1, littleEndian(bytes, data + 7, 3) + 1];
		// Each side takes 14 bits. The two above them only say how to scale.
		case 'VP8 ':
			return [littleEndian(bytes, data + 6, 2) & 0x3fff, littleEndian(bytes, data + 8, 2) & 0x3fff];
		case 'VP8L': {
			const sides = littleEndian(bytes, data + 1, 4);
			return [(sides & 0x3fff) + 1, ((sides >>> 14) & 0x3fff) + 1];
		}
		default:
			return [];
	}
};

/** The height and width a JPEG segment gives, if it is one of the frame headers. */
const jpegSides = (bytes: Uint8Array, { kind, start }: Section): number[] => {
	const isFrameHeader =
		Number(kind) >= 0xc0 && Number(kind) <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(Number(kind));
	if (!isFrameHeader) return [];
	return [bytes[start + 5]! * 256 + bytes[start + 6]!, bytes[start + 7]! * 256 + bytes[start + 8]!];
};

/** A small file can still hold a huge picture, which takes a lot of memory to show. */
const isStoredSize = (sides: readonly number[]): boolean =>
	sides.length > 0 && sides.every((side) => side > 0 && side <= PICTURE_MAX_SIDE);

/**
 * The type of a picture Maal can store: a WebP or JPEG of at most `PICTURE_MAX_SIDE`, without
 * metadata. Null for anything else.
 */
export const pictureType = (bytes: Uint8Array): PictureType | null => {
	const chunks = webpChunks(bytes);
	if (chunks) {
		const sides = chunks.flatMap((chunk) => webpSides(bytes, chunk));
		return !chunks.some(isWebpMetadata) && isStoredSize(sides) ? 'image/webp' : null;
	}
	const segments = jpegSegments(bytes);
	if (!segments || segments.some(isJpegMetadata)) return null;
	return isStoredSize(segments.flatMap((segment) => jpegSides(bytes, segment)))
		? 'image/jpeg'
		: null;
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
