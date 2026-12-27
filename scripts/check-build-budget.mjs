import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const clientDirectory = '.svelte-kit/output/client';
const clientManifestPath = join(clientDirectory, '.vite/manifest.json');
const serverManifestPath = '.svelte-kit/output/server/manifest-full.js';

export const findPageNodeIds = (routes, pathname) => {
	const route = routes.find((candidate) => candidate.page && candidate.pattern.test(pathname));
	if (!route?.page) throw new Error(`No built page route matches ${pathname}.`);

	return [...route.page.layouts, route.page.leaf].filter(Number.isInteger);
};

export const collectStaticJavaScriptFiles = (manifest, entryNames) => {
	const keysByName = new Map(
		Object.entries(manifest).map(([key, descriptor]) => [descriptor.name, key])
	);
	const files = new Set();
	const visited = new Set();

	const visit = (key) => {
		if (visited.has(key)) return;
		visited.add(key);

		const descriptor = manifest[key];
		if (!descriptor) throw new Error(`Built client manifest is missing ${key}.`);
		if (descriptor.file?.endsWith('.js')) files.add(descriptor.file);
		for (const importedKey of descriptor.imports ?? []) visit(importedKey);
	};

	for (const entryName of entryNames) {
		const key = keysByName.get(entryName);
		if (!key) throw new Error(`Built client manifest is missing entry ${entryName}.`);
		visit(key);
	}

	return files;
};

/** One string from the test profiles' data and one from their button (src/lib/client/test-profile.ts). */
const testProfileMarkers = ['org_test_profile_', 'Use a test profile'];

/** Test profiles are for local builds. A build that will be deployed must not contain them. */
const assertNoTestProfiles = async () => {
	const entries = await readdir('.svelte-kit/output', { recursive: true, withFileTypes: true });
	for (const entry of entries) {
		if (!entry.isFile()) continue;
		const file = join(entry.parentPath, entry.name);
		const content = await readFile(file, 'utf8');
		const marker = testProfileMarkers.find((candidate) => content.includes(candidate));
		if (marker) {
			throw new Error(
				`${file} contains the test profiles ("${marker}"). Build without VITE_MAAL_TEST_PROFILE.`
			);
		}
	}
	console.log(`No test profiles in ${entries.length} built files.`);
};

/**
 * Selectors like `.group:has(.badge) *`, which Tailwind makes from a `group-has-` class, and
 * `.home:has(.badge) .hero *`. With one of them on a page, the browser styles the whole page again
 * each time any element comes or goes.
 */
export const findPageWideHasSelectors = (css) =>
	[...css.matchAll(/[^{}]*:has\([^{}]*\s\*[^{}]*(?=\{)/g)].map(([selector]) => selector.trim());

const assertNoPageWideHasSelectors = async () => {
	const entries = await readdir(clientDirectory, { recursive: true });
	const styles = entries.filter((name) => name.endsWith('.css'));
	for (const name of styles) {
		const [selector] = findPageWideHasSelectors(
			await readFile(join(clientDirectory, name), 'utf8')
		);
		if (selector) {
			throw new Error(
				`${name} restyles the whole page on every change: "${selector}". Let the component set a class instead.`
			);
		}
	}
	console.log(`No page-wide :has() selectors in ${styles.length} stylesheets.`);
};

/** The groups in `vite.config.ts` that hold the planner's code. */
const plannerGroups = new Set(['data', 'start', 'onboarding', 'app', 'plan']);

/**
 * A section of the homepage that shares code with the planner must share it from the group for every
 * page. SvelteKit doesn't link the styles of the other groups there, so it would look different.
 */
const assertHomepageStandsAlone = (manifest) => {
	const chunks = Object.values(manifest);
	const plannerFiles = new Map(
		chunks.filter(({ name }) => plannerGroups.has(name)).map(({ name, file }) => [file, name])
	);
	const sections = chunks.filter(({ src }) =>
		src?.startsWith('src/lib/components/marketing/home/')
	);
	for (const { name, src } of sections) {
		for (const file of collectStaticJavaScriptFiles(manifest, [name])) {
			const group = plannerFiles.get(file);
			if (group) {
				throw new Error(
					`${src} needs code from the "${group}" group. Move what they share to "every-page" in vite.config.ts.`
				);
			}
		}
	}
	console.log(`No planner code in ${sections.length} sections of the homepage.`);
};

/** A device needs the names that ship with the app once, to store them. The planner starts without. */
const assertCatalogLoadsLater = (manifest, firstFiles) => {
	for (const name of ['foods', 'units']) {
		const chunk = Object.values(manifest).find((candidate) => candidate.name === name);
		if (!chunk) throw new Error(`No "${name}" group in the build. Check vite.config.ts.`);
		if (firstFiles.has(chunk.file)) {
			throw new Error(`The planner starts with all the names in the "${name}" group.`);
		}
	}
	console.log('The planner starts without the names of all foods and units.');
};

const run = async () => {
	await assertNoTestProfiles();
	await assertNoPageWideHasSelectors();
	const budgets = JSON.parse(await readFile('performance-budgets.json', 'utf8'));
	const clientManifest = JSON.parse(await readFile(clientManifestPath, 'utf8'));
	assertHomepageStandsAlone(clientManifest);
	const { manifest: serverManifest } = await import(pathToFileURL(serverManifestPath).href);
	const firstFiles = (path) =>
		collectStaticJavaScriptFiles(clientManifest, [
			'entry/start',
			'entry/app',
			...findPageNodeIds(serverManifest._.routes, path).map((id) => `nodes/${id}`)
		]);
	assertCatalogLoadsLater(clientManifest, firstFiles('/plan'));
	const initialPath = budgets.initialSpaPath ?? '/';
	const files = firstFiles(initialPath);
	const gzipSizes = await Promise.all(
		[...files].map(async (file) => gzipSync(await readFile(join(clientDirectory, file))).byteLength)
	);
	const gzipBytes = gzipSizes.reduce((total, size) => total + size, 0);

	if (gzipBytes > budgets.initialSpaEntryGzipBytes) {
		throw new Error(
			`Initial SPA entry for ${initialPath} is ${gzipBytes} bytes gzip; budget is ${budgets.initialSpaEntryGzipBytes} bytes.`
		);
	}

	console.log(
		`Initial SPA entry for ${initialPath}: ${gzipBytes} / ${budgets.initialSpaEntryGzipBytes} bytes gzip across ${files.size} files.`
	);
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run();
