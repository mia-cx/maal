/**
 * Measures how many ingredient lines the app links to a shipped food, on the recipes in
 * `docs/research/food-match-corpus.json`. It reads each recipe the way an import does.
 *
 * `--misses <language>` lists the unlinked lines of the tuning recipes. Improve the names with
 * those only: the held-out recipes show how well the names work on recipes nobody looked at.
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { createServer } from 'vite';

const misses = process.argv.includes('--misses')
	? process.argv[process.argv.indexOf('--misses') + 1]
	: null;
const { recipes } = JSON.parse(await readFile('docs/research/food-match-corpus.json', 'utf8'));
const vite = await createServer({
	appType: 'custom',
	// Without the app's plugins, because SvelteKit's adapter starts a Worker that never stops.
	configFile: false,
	logLevel: 'error',
	resolve: { alias: { $lib: fileURLToPath(new URL('../src/lib', import.meta.url)) } },
	server: { middlewareMode: true, ws: false }
});

try {
	const { createRecipeReader, SHIPPED_CATALOG } = await vite.ssrLoadModule(
		'/src/lib/recipes/source-normalization.ts'
	);
	const read = recipes.map((recipe) => {
		const { language, lines } = recipe;
		const reader = createRecipeReader(SHIPPED_CATALOG, { language, lines });
		return { ...recipe, read: lines.map((line) => reader.readLine(line)) };
	});

	if (misses !== null) {
		for (const recipe of read) {
			if (recipe.language !== misses || recipe.split !== 'tuning') continue;
			for (const line of recipe.read) if (line.foodId === null) console.log(line.originalText);
		}
	} else {
		const share = (group) => {
			const lines = group.flatMap((recipe) => recipe.read);
			const linked = lines.filter(({ foodId }) => foodId !== null).length;
			return `${linked}/${lines.length} (${Math.round((100 * linked) / lines.length)}%)`;
		};
		const row = (name, group) => ({
			language: name,
			recipes: group.length,
			all: share(group),
			tuning: share(group.filter(({ split }) => split === 'tuning')),
			'held-out': share(group.filter(({ split }) => split === 'held-out'))
		});
		console.table([
			...[...Map.groupBy(read, ({ language }) => language)].map(([name, group]) =>
				row(name, group)
			),
			row('all', read)
		]);
	}
} finally {
	await vite.close();
}
