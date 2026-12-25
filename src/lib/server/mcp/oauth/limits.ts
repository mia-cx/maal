import { parseIpv6Groups } from '$lib/server/recipe-import/fetch.js';

/**
 * The network a request comes from. One IPv6 subscriber controls a whole /64, so its addresses count
 * together.
 */
const clientNetwork = (request: Request): string => {
	const address = request.headers.get('cf-connecting-ip') ?? 'local';
	const groups = address.includes(':') ? parseIpv6Groups(address) : null;
	return groups ? groups.slice(0, 4).join(':') : address;
};

/** Counts a request to an endpoint anyone can call. False when this network called it too often. */
export const withinRateLimit = async (
	limiter: RateLimit,
	request: Request,
	endpoint: string
): Promise<boolean> =>
	(await limiter.limit({ key: `${endpoint}:${clientNetwork(request)}` })).success;
