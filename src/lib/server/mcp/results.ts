import type { CallToolResult } from '@modelcontextprotocol/server';

import { PICTURE_SCHEME } from '$lib/domain/pictures.js';

export const isUpload = (image: unknown): boolean =>
	typeof image === 'string' && image.startsWith(PICTURE_SCHEME);

export interface ToolError {
	readonly code: string;
	readonly message: string;
	readonly suggestion?: string;
}

export const toolError = (code: string, message: string, suggestion?: string): ToolError => ({
	code,
	message,
	...(suggestion ? { suggestion } : {})
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Every recipe and meal in a result says whether it has a picture. The address of an upload stays
 * out, because it is private to the people who can see the recipe or meal in Maal.
 */
const withPictureFlags = (value: unknown): unknown => {
	if (Array.isArray(value)) return value.map(withPictureFlags);
	if (!isRecord(value)) return value;
	const { imageUrl } = value;
	const entries = Object.entries(value).map(([key, field]) => [key, withPictureFlags(field)]);
	return {
		...Object.fromEntries(entries),
		...(imageUrl === undefined ? {} : { hasPicture: imageUrl !== null }),
		...(isUpload(imageUrl) ? { imageUrl: null } : {})
	};
};

export const toolResult = (result: unknown, isError = false): CallToolResult => {
	const value = withPictureFlags(result);
	const structuredContent = isRecord(value) ? value : { value };
	return {
		content: [{ type: 'text', text: JSON.stringify(structuredContent, null, 2) }],
		structuredContent,
		...(isError ? { isError: true } : {})
	};
};

export const isToolError = (value: unknown): value is ToolError =>
	isRecord(value) && typeof value.code === 'string' && typeof value.message === 'string';
