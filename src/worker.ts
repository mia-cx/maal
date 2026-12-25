import { handleScheduledMaintenance } from './lib/server/maintenance/scheduled.js';
import {
	stagingProofLogEvent,
	stagingProofTelemetry,
	withStagingProofTelemetry
} from './lib/server/observability/staging-proof.js';
import { withoutWww } from './lib/www-redirect.js';

// The adapter writes this module during `pnpm build`; Wrangler then bundles it through this entrypoint.
import svelteKitWorker from '../.svelte-kit/cloudflare/_worker.js';

export default {
	async fetch(request, env, ctx) {
		const location = withoutWww(request.url);
		if (location) return new Response(null, { status: 301, headers: { location } });
		const telemetry = stagingProofTelemetry(request, env);
		if (!telemetry) return svelteKitWorker.fetch(request, env, ctx);
		const response = await svelteKitWorker.fetch(request, telemetry.environment, ctx);
		console.log(stagingProofLogEvent(request, telemetry));
		return withStagingProofTelemetry(response, telemetry.evidence);
	},
	async scheduled(_controller, env) {
		await handleScheduledMaintenance(env);
	}
} satisfies ExportedHandler<Env>;
