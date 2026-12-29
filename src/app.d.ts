// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
	namespace App {
		/** `hooks.server.ts` fills it. */
		interface Platform {
			env: Env;
			ctx: Pick<ExecutionContext, 'waitUntil'>;
		}

		// interface Error {}
		// interface Locals {}
		// interface PageData {}
		// interface PageState {}
	}
}

export {};
