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

export default defineConfig({
	environments: {
		client: { build: { sourcemap: reportsErrors && 'hidden' } },
		ssr: { build: { sourcemap: reportsErrors } }
	},
	plugins: [
		tailwindcss(),
		sveltekit({
			extensions: ['.svelte', '.svx'],
			preprocess: mdsvex({ extensions: ['.svx'] }),
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			adapter: adapter({ config: 'wrangler.sveltekit.jsonc' }),
			typescript: {
				config: (config) => {
					config.include.push('../drizzle.config.ts');
				}
			}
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
					alias: fewFoods,
					// After the unit tests, which otherwise take the cores that Chromium needs.
					sequence: { groupOrder: 2 },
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
