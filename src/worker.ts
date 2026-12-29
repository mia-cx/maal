import { withEnv } from 'cloudflare:workers';

import { handleScheduledMaintenance } from './lib/server/maintenance/scheduled.js';
import { answerOAuthClient } from './lib/server/mcp/oauth/endpoints.js';
import { forgetMissingAppFile } from './lib/server/missing-app-file.js';
import { withErrorReports } from './lib/server/observability/report-error.js';
import {
	stagingProofLogEvent,
	stagingProofTelemetry,
	withStagingProofTelemetry
} from './lib/server/observability/staging-proof.js';
import { withoutWww } from './lib/www-redirect.js';

// The adapter writes this module during `pnpm build`; Wrangler then bundles it through this entrypoint.
import svelteKitWorker from '../.svelte-kit/cloudflare/_worker.js';

const answer = async (request: Request, env: Env, ctx: ExecutionContext): Promise<Response> => {
	const location = withoutWww(request.url);
	if (location) return new Response(null, { status: 301, headers: { location } });
	const oauthResponse = await answerOAuthClient(request, env);
	if (oauthResponse) return oauthResponse;
	const telemetry = stagingProofTelemetry(request, env);
	if (!telemetry) return svelteKitWorker.fetch(request, env, ctx);
	// SvelteKit reads the environment from `cloudflare:workers`, not from the argument.
	const response = await (withEnv(telemetry.environment, () =>
		svelteKitWorker.fetch(request, telemetry.environment, ctx)
	) as ReturnType<typeof svelteKitWorker.fetch>);
	console.log(stagingProofLogEvent(request, telemetry));
	return withStagingProofTelemetry(response, telemetry.evidence);
};

export default {
	fetch: (request, env, ctx) =>
		withErrorReports({ env, ctx }, async () =>
			forgetMissingAppFile(request, await answer(request, env, ctx))
		),
	scheduled: (_controller, env, ctx) =>
		withErrorReports({ env, ctx }, () => handleScheduledMaintenance(env))
} satisfies ExportedHandler<Env>;
