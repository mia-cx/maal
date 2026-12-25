/**
 * Batched D1 reads shared by the user and household sync repositories. Every helper here costs a
 * fixed number of statements, whatever the size of the scope it reads.
 */
import type { MutationReceipt } from '$lib/sync/contracts.js';

export type SqlValue = string | number | null | ArrayBuffer;
export type AudienceKind = 'user' | 'household';

export interface EntityIdentity<Kind extends string = string> {
	readonly entityKind: Kind;
	readonly entityId: string;
}

export interface CommitResult {
	readonly receipt: MutationReceipt;
	/** The aggregate this commit stored, or null for duplicate and rejected mutations. */
	readonly aggregate: unknown | null;
}

export const MAX_COMMIT_ATTEMPTS = 3;
/** Returned by one commit attempt when another commit moved the entity first. */
export const COMMIT_RACED = Symbol('commit raced');

/** One JSON parameter carries any number of IDs, so reads never hit D1's bound-parameter cap. */
export const JSON_IDS = 'SELECT value FROM json_each(?)';
export const JSON_IDENTITIES = `SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]')
	FROM json_each(?)`;
const MANIFEST_CHUNK_SIZE = 1_000;

export const assertIdentifier = (value: string): string => {
	if (!/^[a-z_][a-z0-9_]*$/.test(value)) throw new TypeError('Unsafe SQL identifier.');
	return `"${value}"`;
};

export const kindLiteral = (kind: string): string => {
	if (!/^[A-Za-z_]+$/.test(kind)) throw new TypeError('Unsafe entity kind literal.');
	return `'${kind}'`;
};

const snakeToCamel = (value: string): string =>
	value.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());

export const camelize = (
	row: Record<string, unknown>,
	omitted: readonly string[] = []
): Record<string, unknown> => {
	const omit = new Set(omitted);
	return Object.fromEntries(
		Object.entries(row)
			.filter(([key]) => !omit.has(key))
			.map(([key, value]) => [snakeToCamel(key), value])
	);
};

export const queryAll = async <T = Record<string, unknown>>(
	database: D1Database,
	sql: string,
	...values: SqlValue[]
): Promise<T[]> =>
	(
		await database
			.prepare(sql)
			.bind(...values)
			.all<T>()
	).results;

export const groupBy = <T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> => {
	const groups = new Map<string, T[]>();
	for (const item of items) {
		const group = groups.get(key(item));
		if (group) group.push(item);
		else groups.set(key(item), [item]);
	}
	return groups;
};

export const entityKey = (kind: string, id: string): string => `${kind}\u0000${id}`;

export const identitiesJson = (identities: readonly EntityIdentity[]): string =>
	JSON.stringify(identities.map(({ entityKind, entityId }) => [entityKind, entityId]));

const splitEntityKey = (key: string): [string, string] => {
	const separator = key.indexOf('\u0000');
	return separator === -1 ? [key, ''] : [key.slice(0, separator), key.slice(separator + 1)];
};

/**
 * Marks the live bootstrap changes whose entity a retained change brought back with no deletion
 * since (spec §8.5), so a device recovering through bootstrap shows the Reinstated badge as a pull
 * would have.
 */
export const markReinstated = async <
	Change extends EntityIdentity & { readonly operation: 'upsert' | 'delete' }
>(
	database: D1Database,
	audience: { readonly kind: AudienceKind; readonly id: string },
	changes: readonly Change[]
): Promise<Change[]> => {
	const live = changes.filter(({ operation }) => operation === 'upsert');
	if (live.length === 0) return [...changes];
	const rows = await queryAll<{ entity_kind: string; entity_id: string }>(
		database,
		`SELECT DISTINCT c.entity_kind, c.entity_id FROM sync_changes c
		 WHERE c.audience_kind = ${kindLiteral(audience.kind)} AND c.audience_id = ?
		 AND (c.entity_kind, c.entity_id) IN (${JSON_IDENTITIES})
		 AND json_extract(c.payload, '$.payload.reinstated') = 1
		 AND NOT EXISTS (SELECT 1 FROM sync_changes d
		  WHERE d.entity_kind = c.entity_kind AND d.entity_id = c.entity_id
		  AND d.audience_kind = c.audience_kind AND d.audience_id = c.audience_id
		  AND d.operation = 'delete' AND d.seq > c.seq)`,
		audience.id,
		identitiesJson(live)
	);
	const revived = new Set(rows.map((row) => entityKey(row.entity_kind, row.entity_id)));
	return changes.map((change) =>
		change.operation === 'upsert' && revived.has(entityKey(change.entityKind, change.entityId))
			? { ...change, reinstated: true as const }
			: change
	);
};

/** The newest committed sequence for one entity; any commit to the entity moves it. */
export const entityHeadSql = (audienceKind: AudienceKind): string =>
	`(SELECT COALESCE(MAX(last_sequence), 0) FROM sync_entity_versions
	  WHERE audience_kind = ${kindLiteral(audienceKind)} AND audience_id = ? AND entity_kind = ?
	  AND entity_id = ?)`;

/**
 * Another head a write batch depends on: `sql`, a scalar subquery over `binds`, returned `value`
 * when the commit read it. The batch commits only while it still does, so a concurrent write to
 * that state rolls the batch back and the commit retries.
 */
export interface CommitGuard {
	readonly sql: string;
	readonly binds: readonly SqlValue[];
	readonly value: number;
}

/** Reads several guards' current values in one statement. */
export const readCommitGuards = async (
	database: D1Database,
	guards: readonly Omit<CommitGuard, 'value'>[]
): Promise<CommitGuard[]> => {
	const row = await database
		.prepare(`SELECT ${guards.map(({ sql }, index) => `${sql} AS g${index}`).join(', ')}`)
		.bind(...guards.flatMap(({ binds }) => binds))
		.first<Record<string, number>>();
	return guards.map((guard, index) => ({ ...guard, value: row?.[`g${index}`] ?? 0 }));
};

export const readCommitGuard = async (
	database: D1Database,
	sql: string,
	...binds: SqlValue[]
): Promise<CommitGuard> => (await readCommitGuards(database, [{ sql, binds }]))[0]!;

/** `guards` as a condition to append after another one with ` AND`, and its binds. */
export const commitGuardSql = (guards: readonly CommitGuard[]) => ({
	sql: guards.map(({ sql }) => ` AND ${sql} = ?`).join(''),
	binds: guards.flatMap(({ binds, value }) => [...binds, value])
});

/** Fails its batch, which then writes nothing at all, unless every guard holds when it runs. */
export const assertStatement = (
	database: D1Database,
	guards: readonly CommitGuard[]
): D1PreparedStatement => {
	const { sql, binds } = commitGuardSql(guards);
	// A change needs a mutation ID, so the row this adds when a guard fails is refused.
	return database
		.prepare(`INSERT INTO sync_changes (mutation_id) SELECT NULL WHERE NOT (1 = 1${sql})`)
		.bind(...binds);
};

/**
 * Lists held entities in entity-key order, optionally after a key, within kinds, or up to a
 * limit. `heldSql` is a predicate on the version row `v` with the audience ID bound as `?1`.
 */
export const listHeldIdentities = async <Kind extends string>(
	database: D1Database,
	audience: { readonly kind: AudienceKind; readonly id: string },
	heldSql: string,
	options: {
		readonly afterEntityKey?: string | null;
		readonly kinds?: readonly Kind[];
		readonly limit?: number;
	}
): Promise<EntityIdentity<Kind>[]> => {
	const params: SqlValue[] = [audience.id];
	const parameter = (value: SqlValue) => {
		params.push(value);
		return `?${params.length}`;
	};
	const filters: string[] = [];
	if (options.kinds) {
		filters.push(`v.entity_kind IN (${options.kinds.map((kind) => parameter(kind)).join(', ')})`);
	}
	if (options.afterEntityKey != null) {
		const [kind, id] = splitEntityKey(options.afterEntityKey);
		filters.push(`(v.entity_kind, v.entity_id) > (${parameter(kind)}, ${parameter(id)})`);
	}
	const limit = options.limit === undefined ? '' : `LIMIT ${parameter(options.limit)}`;
	const rows = await queryAll<{ entity_kind: Kind; entity_id: string }>(
		database,
		`SELECT DISTINCT v.entity_kind, v.entity_id FROM sync_entity_versions v
		 WHERE v.audience_kind = ${kindLiteral(audience.kind)} AND v.audience_id = ?1
		 ${filters.map((filter) => `AND ${filter}`).join(' ')}
		 AND ${heldSql}
		 ORDER BY v.entity_kind, v.entity_id ${limit}`,
		...params
	);
	return rows.map((row) => ({ entityKind: row.entity_kind, entityId: row.entity_id }));
};

/** Returns the entity keys of the manifest entries the audience still holds. */
export const heldManifestKeys = async (
	database: D1Database,
	audience: { readonly kind: AudienceKind; readonly id: string },
	heldSql: string,
	manifest: readonly EntityIdentity[]
): Promise<Set<string>> => {
	const chunks: EntityIdentity[][] = [];
	for (let index = 0; index < manifest.length; index += MANIFEST_CHUNK_SIZE) {
		chunks.push(manifest.slice(index, index + MANIFEST_CHUNK_SIZE));
	}
	const rows = await Promise.all(
		chunks.map((chunk) =>
			queryAll<{ entity_kind: string; entity_id: string }>(
				database,
				`SELECT DISTINCT v.entity_kind, v.entity_id FROM sync_entity_versions v
				 WHERE v.audience_kind = ${kindLiteral(audience.kind)} AND v.audience_id = ?1
				 AND (v.entity_kind, v.entity_id) IN (
				  SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?2))
				 AND ${heldSql}`,
				audience.id,
				identitiesJson(chunk)
			)
		)
	);
	return new Set(rows.flat().map((row) => entityKey(row.entity_kind, row.entity_id)));
};

/** Sidecar reads for recipes or meals, ordered to match the order the aggregate wrote them. */
const sidecarReads = (owner: 'recipe' | 'meal') => {
	const ownerId = `${owner}_id`;
	const within = `${ownerId} IN (${JSON_IDS})`;
	return [
		[
			'ingredients',
			`SELECT * FROM ${owner}_ingredients WHERE ${within} ORDER BY ${ownerId}, line_index`,
			['optional']
		],
		[
			'instructions',
			`SELECT * FROM ${owner}_instructions WHERE ${within} ORDER BY ${ownerId}, step_index`,
			[]
		],
		[
			'instructionEvents',
			`SELECT e.*, i.${ownerId} FROM ${owner}_instruction_events e
			 JOIN ${owner}_instructions i ON i.id = e.${owner}_instruction_id
			 WHERE i.${within} ORDER BY i.${ownerId}, i.step_index, e.rowid`,
			[]
		],
		[
			'applianceRequirements',
			`SELECT * FROM ${owner}_appliance_requirements WHERE ${within}
			 ORDER BY ${ownerId}, appliance`,
			['required']
		],
		[
			'classifications',
			`SELECT * FROM ${owner}_classifications WHERE ${within}
			 ORDER BY ${ownerId}, kind, normalized_value, locale`,
			[]
		],
		['media', `SELECT * FROM ${owner}_media WHERE ${within} ORDER BY ${ownerId}, position`, []],
		[
			'nutritionFacts',
			`SELECT * FROM ${owner}_nutrition_facts WHERE ${within}
			 ORDER BY ${ownerId}, schema_org_property`,
			[]
		]
	] as const;
};

/** Reads the seven sidecar collections of many recipes or meals in seven statements. */
export const readSidecars = async (
	database: D1Database,
	owner: 'recipe' | 'meal',
	ownerIds: readonly string[]
): Promise<Map<string, Record<string, unknown[]>>> => {
	const reads = sidecarReads(owner);
	const ownerId = `${owner}_id`;
	const ids = JSON.stringify(ownerIds);
	const results = await Promise.all(reads.map(([, sql]) => queryAll(database, sql, ids)));
	const sidecars = new Map<string, Record<string, unknown[]>>(
		ownerIds.map((id) => [id, Object.fromEntries(reads.map(([property]) => [property, []]))])
	);
	reads.forEach(([property, , booleans], index) => {
		for (const row of results[index]!) {
			const record = camelize(row, [ownerId]);
			for (const key of booleans) if (key in record) record[key] = record[key] === 1;
			sidecars.get(String(row[ownerId]))?.[property]!.push(record);
		}
	});
	return sidecars;
};
