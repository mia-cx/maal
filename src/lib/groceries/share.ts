/**
 * Sends text through the device's share menu, or copies it where there is none. Both work offline.
 * Someone who closes the menu changed their mind, so that copies nothing.
 */
export const shareText = async (text: string): Promise<'shared' | 'copied' | 'cancelled'> => {
	if (typeof navigator.share === 'function') {
		try {
			await navigator.share({ text });
			return 'shared';
		} catch (cause) {
			if (cause instanceof DOMException && cause.name === 'AbortError') return 'cancelled';
		}
	}
	await navigator.clipboard.writeText(text);
	return 'copied';
};
