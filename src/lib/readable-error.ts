import * as m from '$lib/paraglide/messages';

/** An error whose message is written for the person, in their language. */
export class ReadableError extends Error {
	/** Local commands pass on an error with a tag, and replace any other with a general one. */
	readonly _tag = 'ReadableError';
}

/** Whether a local save failed because the browser has no storage left. */
export const isDeviceFull = (cause: unknown): boolean =>
	typeof cause === 'object' &&
	cause !== null &&
	'_tag' in cause &&
	cause._tag === 'LocalQuotaExceededError';

/** What the screen says when something fails. Other errors speak to developers, in English. */
export const errorText = (cause: unknown, fallback: string): string => {
	if (cause instanceof ReadableError) return cause.message;
	return isDeviceFull(cause) ? m.app_device_full() : fallback;
};
