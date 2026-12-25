/**
 * Runs before every server test file loads. The WorkOS library keeps the `fetch` it starts with, so a
 * test that replaces it too late would reach the real service. Without a replacement, a call fails.
 */
globalThis.fetch = async (input) => {
	throw new Error(`Tests don't use the network: ${input instanceof Request ? input.url : input}`);
};
