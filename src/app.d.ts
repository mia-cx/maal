// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
	namespace App {
		interface Platform {
			env: Env;
			ctx: ExecutionContext;
			caches: CacheStorage;
			cf?: IncomingRequestCfProperties;
		}

		// interface Error {}
		// interface Locals {}
		// interface PageData {}
		interface PageState {
			/** The place someone comes back to with a new plan. The menu and the plan open theirs again. */
			opens?: import('$lib/domain/billing/plan-places.js').PlanPlace;
		}
	}
}

export {};
