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
		// Without indentation, which an assistant would have to remember too.
		content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
		structuredContent,
		...(isError ? { isError: true } : {})
	};
};

const isToolError = (value: unknown): value is ToolError =>
	isRecord(value) &&
	!(value instanceof Error) &&
	typeof value.code === 'string' &&
	typeof value.message === 'string';

const UNREADABLE_PAGE = 'Maal could not open that page. Check the link, or pass the recipe itself.';

/** What an agent can do about a refusal from the rest of the Worker. */
const refusalHelp: Readonly<Record<string, string>> = {
	invalid_url: UNREADABLE_PAGE,
	private_host: UNREADABLE_PAGE,
	too_many_redirects: UNREADABLE_PAGE,
	timeout: UNREADABLE_PAGE,
	response_too_large: UNREADABLE_PAGE,
	fetch_failed: UNREADABLE_PAGE,
	recipe_not_found: 'That page has no recipe Maal can read. Pass the recipe itself instead.',
	candidate_invalid: 'That page has no recipe Maal can read. Pass the recipe itself instead.',
	rate_limited: 'Too many links in a short time. Wait a minute, then try again.',
	write_rejected:
		'Maal refused this change. A plannedCookUserId must be the user ID of a household member.',
	not_found: 'Nothing with that ID was found.',
	membership_not_found: 'No member of this household has that membershipId.',
	last_admin: 'A household keeps at least one admin.',
	billing_owner_required: 'This member pays for the plan, so they have to stay.',
	directory_managed: 'This member is managed outside Maal.'
};

/**
 * What an agent is told about a failure. Only Maal's own errors carry a tag. The code and message of
 * any other one, such as WorkOS's, stay out.
 */
export const asToolError = (cause: unknown): ToolError => {
	if (isToolError(cause)) return cause;
	const code =
		isRecord(cause) && '_tag' in cause && typeof cause.code === 'string'
			? cause.code
			: 'tool_failed';
	return toolError(code, refusalHelp[code] ?? 'The tool could not complete this request.');
};
