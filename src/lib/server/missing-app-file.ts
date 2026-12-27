/**
 * Keeps browsers from remembering that a file of the app is missing. Cloudflare gives a 404 under
 * `/_app/immutable/` the cache time of the files there, a year. While a deploy spreads, a new page can
 * ask for a file that is not there yet, and would then stay broken when it is.
 */
export const forgetMissingAppFile = (request: Request, response: Response): Response => {
	if (response.status !== 404 || !new URL(request.url).pathname.startsWith('/_app/')) {
		return response;
	}
	const answer = new Response(response.body, response);
	answer.headers.set('cache-control', 'no-store');
	return answer;
};
