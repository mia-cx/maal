import { fileURLToPath } from 'node:url';

import { paraglideVitePlugin } from '@inlang/paraglide-js';
import tailwindcss from '@tailwindcss/vite';
import { playwright } from '@vitest/browser-playwright';
import { mdsvex } from 'mdsvex';
import { defineConfig } from 'vitest/config';
import adapter from '@sveltejs/adapter-cloudflare';
import { sveltekit } from '@sveltejs/kit/vite';

// Miniflare starts workerd processes. Keep these suites out of the parallel
// unit/browser pool so runner contention cannot consume their assertion budget.
const d1TestFiles = [
	'tests/unit/*-d1.spec.ts',
	'tests/unit/d1-read-cost.spec.ts',
	'tests/unit/d1-schema-baseline.spec.ts',
	'tests/unit/billing-live-membership.spec.ts',
	'tests/unit/billing-trial-maintenance.spec.ts',
	'tests/unit/billing-deletion-reconciliation.spec.ts',
	'tests/unit/household-retention.spec.ts',
	'tests/unit/scheduled-retention.spec.ts',
	'tests/unit/mcp-key-routes.spec.ts',
	'tests/unit/mcp-authorization.spec.ts',
	'tests/unit/recipe-url-import.spec.ts'
];

/** Keeps opening a test database cheap. See the replacement file for why that is enough. */
const fewerFoodNames = [
	{
		find: /^\.\/foods\.(?:da|de|es|fr|it|no|pt|sv)\.js$/,
		replacement: fileURLToPath(new URL('tests/fixtures/no-food-names.ts', import.meta.url))
	}
];

/** Three foods for the browser tests, where storing a row is much slower than in the unit tests. */
const fewFoods = [
	...fewerFoodNames,
	{
		find: /^(?:\.|\$lib\/domain\/taxonomy)\/seed\/rows\.js$/,
		replacement: fileURLToPath(new URL('tests/fixtures/few-foods.ts', import.meta.url))
	}
];

const fullCatalogTest = 'tests/browser/full-catalog.spec.ts';

/** A function, because Vitest changes the configuration of a project in place. */
const inChromium = () => ({
	enabled: true,
	headless: true,
	provider: playwright(),
	instances: [{ browser: 'chromium' as const }]
});

/**
 * Only a build that reports errors makes source maps. The deploy sends them to Sentry and deletes
 * the public ones. The server's stay linked, because Wrangler reads them when it bundles the Worker.
 */
const reportsErrors = Boolean(process.env.VITE_SENTRY_DSN);

/**
 * Puts the code of the first screens in a few files. Without it the planner starts with 120 files,
 * half of them under 1 KB, and a small computer spends more time on each file than on what is in it.
 *
 * Each group holds the files it names and everything they import that no group before it has. So the
 * order matters: from what every page needs to what only the plan needs. A page that takes one line
 * from a group downloads all of it. `pnpm perf:budget` fails when that happens to the homepage.
 */
const fewerFiles = {
	groups: [
		// SvelteKit's first file sets the version here, and only then loads the rest. Together with the
		// rest, the version would come too late, and every page would look out of date.
		{
			name: 'version',
			test: [/@sveltejs\/kit\/src\/runtime\/client\/payload\.js$/, /vite\/preload-helper/]
		},
		{
			name: 'every-page',
			test: [
				/@sveltejs\/kit\/src\/runtime\/client\/client-entry\.js$/,
				/src\/hooks\.client\.ts$/,
				/src\/routes\/\+layout\.svelte$/,
				// SvelteKit loads the error page along with every page.
				/src\/lib\/components\/error-place\.svelte$/,
				/src\/lib\/components\/marketing\/marketing-shell\.svelte$/,
				/svelte\/src\/(?:motion|reactivity)\//,
				/@sveltejs\/kit\/src\/exports\/index\.js$/,
				/@lucide\/svelte\/dist\/(?:Icon\.svelte|utils\/)/,
				/src\/lib\/next-task\.ts$/,
				/src\/lib\/client\/local\/signed-in\.ts$/,
				// The homepage and the plan page write prices the same way.
				/src\/lib\/components\/billing\/price-text\.ts$/,
				// The week and the month, which the homepage shows too. Styles in a later group never reach it.
				/dashboard\/(?:multi-day-column|month-day-cell|meal-pool|meal-drag-overlay)\.svelte$/,
				/dashboard\/meal-check-in-form\.svelte$/,
				/dashboard\/(?:meal-drag\.svelte|schedule-dnd|schedule-ordering)\.ts$/,
				/src\/lib\/taxonomy\/empty-preferences\.ts$/
			]
		},
		// The homepage shows amounts too, and it can't need the database.
		{ name: 'amounts', test: [/src\/lib\/recipes\/ingredient-display\.ts$/] },
		// `shipped.ts` reads the food names from the device. It is here, or it would bring all of them.
		{
			name: 'data',
			test: [
				/src\/lib\/client\/local\/(?:browser|recovery)\.ts$/,
				/src\/lib\/client\/profile-language\.ts$/,
				/taxonomy\/seed\/shipped\.ts$/
			]
		},
		{ name: 'units', test: [/taxonomy\/seed\/units\.ts$/] },
		// Only for the first visit, which stores them on the device.
		{ name: 'foods', test: [/taxonomy\/(?:global-seed|seed\/rows|seed\/foods[^/]*)\.ts$/] },
		// Sync and the other background work. After the names, or it would bring all of them.
		{ name: 'start', test: [/src\/lib\/client\/start\.ts$/] },
		// Before the app, which shares some of it, so that someone new doesn't wait for the whole app.
		{ name: 'onboarding', test: [/src\/routes\/onboarding\/\+page\.svelte$/] },
		{ name: 'app', test: [/src\/routes\/\(app\)\/\+layout\.svelte$/] },
		{ name: 'plan', test: [/src\/routes\/\(app\)\/plan\/\+page\.svelte$/] }
	].map(({ name, test }, index, { length }) => ({
		name,
		test: (id: string) => test.some((pattern) => pattern.test(id)),
		priority: length - index
	}))
};

/** `$lib` in every import. `tsconfig.json` holds the same address for TypeScript. */
const lib = { find: '$lib', replacement: fileURLToPath(new URL('src/lib', import.meta.url)) };

export default defineConfig({
	resolve: { alias: [lib] },
	environments: {
		client: {
			build: {
				sourcemap: reportsErrors && 'hidden',
				rolldownOptions: { output: { codeSplitting: fewerFiles } }
			}
		},
		ssr: {
			build: { sourcemap: reportsErrors },
			// `pnpm dev` finds every package at the start. One found later fails the page that needed it.
			optimizeDeps: { entries: ['src/hooks.server.ts', 'src/routes/**/+*.{svelte,ts}'] }
		}
	},
	plugins: [
		{
			name: 'legal-translations',
			apply: 'build',
			// Give the service worker a way to cache translations only when someone reads them.
			outputOptions(options) {
				const names = options.chunkFileNames;
				if (this.environment.name !== 'client' || typeof names !== 'function') return;
				options.chunkFileNames = (chunk) =>
					/\/legal-content\/[^/]+\/[\d-]+\.[a-z]{2}\.svx$/.test(chunk.facadeModuleId ?? '')
						? '_app/immutable/legal/[hash].js'
						: names(chunk);
			}
		},
		tailwindcss(),
		sveltekit({
			// Offline the /plan shell also opens at /legal/terms and deeper archive addresses.
			// Relative scripts would resolve under /legal/ and the router would lose the prefix.
			paths: { relative: false },
			extensions: ['.svelte', '.svx'],
			preprocess: mdsvex({ extensions: ['.svx'] }),
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			// The adapter starts a local Worker for every Vite server. The tests bring their own environment.
			adapter: process.env.VITEST ? undefined : adapter({ config: 'wrangler.sveltekit.jsonc' }),
			// `hooks.client.ts` does it, once the first screen is there.
			serviceWorker: { register: false },
			// The service worker finds new versions.
			version: { pollInterval: 0 }
		}),

		paraglideVitePlugin({
			project: './project.inlang',
			outdir: './src/lib/paraglide',
			strategy: ['url']
		})
	],
	optimizeDeps: {
		include: [
			'@lucide/svelte/icons/chevron-down',
			'@lucide/svelte/icons/chevron-up',
			'@lucide/svelte/icons/flask-conical',
			'@lucide/svelte/icons/flask-conical-off',
			'@lucide/svelte/icons/grip-vertical',
			'@lucide/svelte/icons/message-square-text',
			'@lucide/svelte/icons/minus',
			'@lucide/svelte/icons/plus',
			'@lucide/svelte/icons/repeat',
			'@lucide/svelte/icons/star',
			'@lucide/svelte/icons/timer',
			'@solar-icons/svelte/Outline'
		]
	},
	test: {
		alias: [
			{
				find: 'cloudflare:workers',
				replacement: fileURLToPath(new URL('tests/fixtures/cloudflare-workers.ts', import.meta.url))
			}
		],
		expect: {
			requireAssertions: true,
			// How long `expect.poll` and `expect.element` keep trying, which costs nothing once they
			// succeed. The default second is too short on a busy machine. Every test has more time than this.
			poll: { timeout: 10_000 }
		},
		maxWorkers: 4,
		coverage: {
			provider: 'v8',
			reporter: ['text', 'html', 'json-summary'],
			reportsDirectory: './coverage',
			include: ['src/lib/**/*.{ts,svelte}', 'src/routes/**/*.{ts,svelte}'],
			exclude: ['src/**/*.d.ts', 'src/lib/paraglide/**']
		},
		projects: [
			{
				extends: './vite.config.ts',
				test: {
					name: 'server',
					environment: 'node',
					include: ['src/**/*.{test,spec}.{js,ts}', 'tests/unit/**/*.{test,spec}.{js,ts}'],
					exclude: ['src/**/*.svelte.{test,spec}.{js,ts}', ...d1TestFiles],
					setupFiles: ['tests/fixtures/no-network.ts', 'tests/fixtures/english.ts'],
					alias: fewerFoodNames,
					// The first database a file opens also loads the catalog, which is slow on a busy machine.
					testTimeout: 15_000,
					hookTimeout: 15_000
				}
			},
			{
				extends: './vite.config.ts',
				test: {
					name: 'd1',
					environment: 'node',
					include: d1TestFiles,
					setupFiles: ['tests/fixtures/no-network.ts', 'tests/fixtures/english.ts'],
					fileParallelism: false,
					sequence: { groupOrder: 1 },
					// These are integration checks, not five-second performance budgets.
					testTimeout: 30_000,
					hookTimeout: 30_000
				}
			},
			{
				extends: './vite.config.ts',
				test: {
					name: 'browser',
					include: ['tests/browser/**/*.{test,spec}.{js,ts}'],
					exclude: [fullCatalogTest],
					setupFiles: ['tests/fixtures/own-database.ts'],
					alias: fewFoods,
					// After the unit tests, which otherwise take the cores that Chromium needs.
					sequence: { groupOrder: 2 },
					// Like the end-to-end tests: one hiccup of a busy runner doesn't stop a deploy.
					retry: process.env.CI ? 1 : 0,
					browser: inChromium()
				}
			},
			{
				extends: './vite.config.ts',
				test: {
					name: 'browser-full-catalog',
					include: [fullCatalogTest],
					// Last, so storing thousands of rows has the machine to itself.
					sequence: { groupOrder: 3 },
					browser: inChromium()
				}
			}
		]
	}
});
