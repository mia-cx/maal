/**
 * Writes the D1 migration that brings the catalog tables up to `src/lib/domain/taxonomy/global-seed.ts`.
 *
 * It replays every earlier migration in memory and writes only the rows they lack or hold
 * differently, so a migration that has run anywhere is never touched. To change the seed after
 * `TARGET` has shipped, make an empty migration with `pnpm db:generate --custom --name <name>`, name
 * it here, and run `pnpm db:generate:seed`.
 */
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { createServer } from 'vite';

const TARGET = '0003_starter_foods.sql';
/** D1 refuses a statement over 100 KB. */
const MAX_STATEMENT_BYTES = 60_000;

const encode = (value) => (typeof value === 'boolean' ? Number(value) : value);
const sqlValue = (value) => {
	if (value === null) return 'NULL';
	if (typeof value === 'number' && Number.isFinite(value)) return String(value);
	if (typeof value === 'string') return `'${value.replaceAll("'", "''")}'`;
	throw new TypeError('The global taxonomy seed contains an unsupported SQL value.');
};

const camelToSnake = (value) => value.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/**
 * Conflict clocks live only in synced records. No household keeps a row that ships, and its column
 * came after the first foods.
 */
const omitted = new Set(['conflictClocks', 'householdId']);

/** Every other field of a seed row by column name. */
const toColumns = (row) =>
	Object.fromEntries(
		Object.entries(row)
			.filter(([key]) => !omitted.has(key))
			.map(([key, value]) => [camelToSnake(key), encode(value)])
	);

/** Splits rows into runs whose values fit in one statement. */
const batches = (lines) => {
	const result = [[]];
	let bytes = 0;
	for (const line of lines) {
		const size = Buffer.byteLength(line) + 3;
		if (bytes + size > MAX_STATEMENT_BYTES) {
			result.push([]);
			bytes = 0;
		}
		result.at(-1).push(line);
		bytes += size;
	}
	return result;
};

/** Writes the rows as statements that name a value once when all of them share it. */
const upsert = (table, rows) => {
	if (rows.length === 0) return [];
	const columns = Object.keys(rows[0]);
	const varying = columns.filter((column) => rows.some((row) => row[column] !== rows[0][column]));
	// A single row varies in nothing, but VALUES still needs a column.
	if (varying.length === 0) varying.push('id');
	const selected = columns.map((column) =>
		varying.includes(column) ? `column${varying.indexOf(column) + 1}` : sqlValue(rows[0][column])
	);
	const updates = columns
		.filter((column) => column !== 'id')
		.map((column) => `\`${column}\` = excluded.\`${column}\``);
	return batches(
		rows.map((row) => `(${varying.map((column) => sqlValue(row[column])).join(', ')})`)
	).map((lines) =>
		[
			`INSERT INTO \`${table}\` (${columns.map((column) => `\`${column}\``).join(', ')})`,
			`SELECT ${selected.join(', ')} FROM (VALUES`,
			`${lines.join(',\n')}`,
			`) WHERE true ON CONFLICT (\`id\`) DO UPDATE SET ${updates.join(', ')};`
		].join('\n')
	);
};

/** The rows of `table` that the migrations before `TARGET` leave to add or change. */
const changedRows = (database, table, seed) => {
	const rows = seed.map(toColumns);
	const existing = new Map(
		database
			.prepare(`SELECT * FROM \`${table}\``)
			.all()
			.map((row) => [row.id, row])
	);
	const ids = new Set(rows.map(({ id }) => id));
	const removed = [...existing.keys()].find((id) => !ids.has(id));
	if (removed !== undefined) {
		throw new TypeError(`${table} row ${removed} has shipped. Recipes may use it, so keep it.`);
	}
	return rows.filter((row) => {
		const current = existing.get(row.id);
		return !current || Object.entries(row).some(([column, value]) => current[column] !== value);
	});
};

const vite = await createServer({
	appType: 'custom',
	// Without the app's plugins, because SvelteKit's adapter starts a Worker that never stops.
	configFile: false,
	resolve: { alias: { $lib: fileURLToPath(new URL('../src/lib', import.meta.url)) } },
	server: { middlewareMode: true, ws: false }
});
try {
	const seed = await vite.ssrLoadModule('/src/lib/domain/taxonomy/global-seed.ts');
	const { validateGlobalTaxonomySeed } = await vite.ssrLoadModule(
		'/src/lib/domain/taxonomy/seed/validate.ts'
	);
	validateGlobalTaxonomySeed();

	const database = new DatabaseSync(':memory:');
	const earlier = (await readdir('drizzle')).filter(
		(name) => name.endsWith('.sql') && name < TARGET
	);
	for (const name of earlier.toSorted()) {
		database.exec(await readFile(`drizzle/${name}`, 'utf8'));
	}

	const statements = [
		['units', seed.GLOBAL_UNIT_SEED],
		['unit_aliases', seed.GLOBAL_UNIT_ALIAS_SEED],
		['foods', seed.GLOBAL_FOOD_SEED],
		['food_aliases', seed.GLOBAL_FOOD_ALIAS_SEED],
		['food_weights', seed.GLOBAL_FOOD_WEIGHT_SEED]
	].flatMap(([table, rows]) => upsert(table, changedRows(database, table, rows)));
	const rendered = [
		'-- Generated from src/lib/domain/taxonomy/global-seed.ts. Do not edit by hand.\n',
		statements.join('\n--> statement-breakpoint\n'),
		'\n'
	].join('');

	const path = `drizzle/${TARGET}`;
	if (!process.argv.includes('--check')) {
		await writeFile(path, rendered, 'utf8');
	} else if ((await readFile(path, 'utf8')) !== rendered) {
		throw new TypeError(
			`${path} differs from src/lib/domain/taxonomy/global-seed.ts. Run \`pnpm db:generate:seed\`.`
		);
	}
} finally {
	await vite.close();
}
