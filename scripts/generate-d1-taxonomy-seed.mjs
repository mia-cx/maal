import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { createServer } from 'vite';

const target = resolve('drizzle/0001_global_taxonomy_seed.sql');
const vite = await createServer({ appType: 'custom', server: { middlewareMode: true } });

const sqlValue = (value) => {
	if (value === null) return 'NULL';
	if (typeof value === 'boolean') return value ? '1' : '0';
	if (typeof value === 'number' && Number.isFinite(value)) return String(value);
	if (typeof value === 'string') return `'${value.replaceAll("'", "''")}'`;
	throw new TypeError('The global taxonomy seed contains an unsupported SQL value.');
};

const camelToSnake = (value) => value.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/** Conflict clocks live only in synced records, and a later migration adds `household_id`. */
const omitted = new Set(['conflictClocks', 'householdId']);

/** Inserts every other field of the seed rows. */
const insert = (table, rows) => {
	if (rows.length === 0) return '';
	const keys = Object.keys(rows[0]).filter((key) => !omitted.has(key));
	const values = rows
		.map((row) => `\t(${keys.map((key) => sqlValue(row[key])).join(', ')})`)
		.join(',\n');
	return `INSERT INTO \`${table}\` (${keys.map((key) => `\`${camelToSnake(key)}\``).join(', ')}) VALUES\n${values};`;
};

try {
	const {
		GLOBAL_FOOD_ALIAS_SEED,
		GLOBAL_FOOD_SEED,
		GLOBAL_FOOD_WEIGHT_SEED,
		GLOBAL_UNIT_ALIAS_SEED,
		GLOBAL_UNIT_SEED,
		validateGlobalTaxonomySeed
	} = await vite.ssrLoadModule('/src/lib/domain/taxonomy/global-seed.ts');
	validateGlobalTaxonomySeed();
	const statements = [
		insert('units', GLOBAL_UNIT_SEED),
		insert('unit_aliases', GLOBAL_UNIT_ALIAS_SEED),
		insert('foods', GLOBAL_FOOD_SEED),
		insert('food_aliases', GLOBAL_FOOD_ALIAS_SEED),
		insert('food_weights', GLOBAL_FOOD_WEIGHT_SEED)
	].filter(Boolean);
	const source = [
		'-- Generated from src/lib/domain/taxonomy/global-seed.ts. Do not edit by hand.',
		statements.join('\n--> statement-breakpoint\n')
	].join('\n');
	const rendered = `${source}\n`;
	if (process.argv.includes('--check')) {
		const current = await readFile(target, 'utf8');
		if (current !== rendered) {
			throw new TypeError(
				'The checked-in D1 taxonomy seed differs from src/lib/domain/taxonomy/global-seed.ts.'
			);
		}
	} else {
		await writeFile(target, rendered, 'utf8');
	}
} finally {
	await vite.close();
}
