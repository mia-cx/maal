import Dexie, { type Table } from 'dexie';
import { uuidv7 } from 'uuidv7';

import { LocalMigrationError } from '$lib/domain/contracts/errors.js';
import type { GroceryItem, GroceryMark, PantryItem } from '$lib/domain/groceries/schema.js';
import {
	seedAliasPrefix,
	type ShippedFoodNames,
	type ShippedUnitNames
} from '$lib/domain/taxonomy/seed/shipped.js';
import { GLOBAL_TAXONOMY_SEED_VERSION } from '$lib/domain/taxonomy/seed/version.js';
import type {
	Food,
	FoodAlias,
	FoodWeight,
	HouseholdFoodDisplayPreference,
	HouseholdUnitDisplayPreference,
	Unit,
	UnitAlias,
	UserFoodDisplayPreference,
	UserFoodPreference,
	UserUnitDisplayPreference
} from '$lib/domain/taxonomy/schema.js';

import type {
	AuthSlotRecord,
	BackfillCheckpointRecord,
	BillingCapabilityRecord,
	HouseholdApplianceRecord,
	HouseholdInviteRecord,
	HouseholdRecord,
	LocalAggregateRecord,
	McpKeySummaryRecord,
	MembershipRecord,
	MetaRecord,
	OutboxRecord,
	PictureRecord,
	ProfileRecord,
	ReinstatementRecord,
	RemoteProjectionMetaRecord,
	SyncScopeRecord,
	UiStateRecord,
	UserAttributionRecord
} from './records.js';
import { pauseLocalCommits } from './commit-activity.js';
import { publishLocalDatabaseEvent } from './database-events.js';
import { getMaalDatabaseName } from './database-name.js';

/**
 * Version 2 adds uploaded pictures and the indexes that find the records using them. Version 3 adds
 * `foodNames` and `unitNames`, for the shipped names that were rows in `foodAliases` and
 * `unitAliases` before. Version 4 adds the grocery list and what is at home.
 */
export const CURRENT_DATABASE_VERSION = 4 as const;
/** A device from before this version has its food and unit names in their old stores. */
const NAMES_MOVED_IN_VERSION = 3;

/**
 * Every index here serves a query or a uniqueness rule. Add one together with the query that needs
 * it: a later version can add an index without touching a record.
 */
export const DATABASE_STORES = {
	meta: '&key',
	profiles: '&profileId,&workosUserId,lastUsedAt,authState',
	authSlots: '&authSlotId,&profileId,workosUserId,sessionState',
	households: '&householdId',
	memberships: '&membershipId,&[householdId+workosUserId],[workosUserId+status]',
	householdInvites: '&id,householdId',
	householdAppliances: '&id,&[householdId+appliance]',
	recipes: '&id,ownerUserId,*searchTokens,imageUrl',
	recipeVersions: '&id,recipeId,recipe.imageUrl',
	meals: '&id,householdId,[householdId+date],sourceRecipeId,deletedAt,imageUrl',
	pictures: '&id,uploadUserId',
	mealCheckIns: '&id,&[mealId+reporterUserId],mealId',
	groceryMarks: '&id,mealId,[householdId+updatedAt]',
	groceryItems: '&id,householdId',
	pantryItems: '&id,&[householdId+foodId]',
	units: '&id,submittedByUserId',
	// `unitAliases` and `foodAliases` hold only the names people add. Read them with
	// `client/taxonomy/alias-names.ts`, together with the shipped ones.
	unitAliases: '&id,submittedByUserId',
	unitNames: '&language',
	foods: '&id,submittedByUserId',
	foodAliases: '&id,submittedByUserId',
	foodNames: '&language',
	foodWeights: '&id,submittedByUserId',
	userFoodPreferences: '&id,&[workosUserId+foodId],workosUserId',
	userFoodDisplayPreferences: '&id,&[workosUserId+foodId+locale],workosUserId',
	householdFoodDisplayPreferences: '&id,&[householdId+foodId+locale],householdId',
	userUnitDisplayPreferences: '&id,&[workosUserId+locale+preferredUnitId],workosUserId',
	householdUnitDisplayPreferences: '&id,&[householdId+locale+preferredUnitId],householdId',
	billingCapabilities: '&householdId',
	mcpKeySummaries: '&id,ownerUserId',
	outbox: '&mutationId,[authSlotId+status+occurredAt],[scopeKind+scopeId+status],aggregateId',
	syncScopes: '&[scopeKind+scopeId]',
	backfillCheckpoints: '&[scopeKind+scopeId+entityKind]',
	uiState: '&key',
	remoteProjectionMeta: '&key',
	userAttributions: '&workosUserId',
	reinstatements: '&[entityKind+entityId]'
} as const;

export type LocalStoreName = keyof typeof DATABASE_STORES;

export { getMaalDatabaseName };

const nowUtc = (): `${string}Z` => new Date().toISOString() as `${string}Z`;

export class MaalDatabase extends Dexie {
	meta!: Table<MetaRecord, string>;
	profiles!: Table<ProfileRecord, string>;
	authSlots!: Table<AuthSlotRecord, string>;
	households!: Table<HouseholdRecord, string>;
	memberships!: Table<MembershipRecord, string>;
	householdInvites!: Table<HouseholdInviteRecord, string>;
	householdAppliances!: Table<HouseholdApplianceRecord, string>;
	recipes!: Table<LocalAggregateRecord, string>;
	recipeVersions!: Table<LocalAggregateRecord, string>;
	meals!: Table<LocalAggregateRecord, string>;
	mealCheckIns!: Table<LocalAggregateRecord, string>;
	groceryMarks!: Table<GroceryMark, string>;
	groceryItems!: Table<GroceryItem, string>;
	pantryItems!: Table<PantryItem, string>;
	pictures!: Table<PictureRecord, string>;
	foods!: Table<Food, string>;
	foodAliases!: Table<FoodAlias, string>;
	foodNames!: Table<ShippedFoodNames, string>;
	foodWeights!: Table<FoodWeight, string>;
	units!: Table<Unit, string>;
	unitAliases!: Table<UnitAlias, string>;
	unitNames!: Table<ShippedUnitNames, string>;
	userFoodPreferences!: Table<UserFoodPreference, string>;
	userFoodDisplayPreferences!: Table<UserFoodDisplayPreference, string>;
	householdFoodDisplayPreferences!: Table<HouseholdFoodDisplayPreference, string>;
	userUnitDisplayPreferences!: Table<UserUnitDisplayPreference, string>;
	householdUnitDisplayPreferences!: Table<HouseholdUnitDisplayPreference, string>;
	billingCapabilities!: Table<BillingCapabilityRecord, string>;
	mcpKeySummaries!: Table<McpKeySummaryRecord, string>;
	outbox!: Table<OutboxRecord, string>;
	syncScopes!: Table<SyncScopeRecord, [string, string]>;
	backfillCheckpoints!: Table<BackfillCheckpointRecord, [string, string, string]>;
	uiState!: Table<UiStateRecord, string>;
	remoteProjectionMeta!: Table<RemoteProjectionMetaRecord, string>;
	userAttributions!: Table<UserAttributionRecord, string>;
	reinstatements!: Table<ReinstatementRecord, [string, string]>;

	constructor(environment: string) {
		super(getMaalDatabaseName(environment));

		this.version(CURRENT_DATABASE_VERSION)
			.stores(DATABASE_STORES)
			.upgrade(async (transaction) => {
				const meta = transaction.table<MetaRecord, string>('meta');
				const previousVersion = Number((await meta.get('databaseVersion'))?.value ?? 0);
				await meta.put({
					key: 'databaseVersion',
					value: CURRENT_DATABASE_VERSION,
					updatedAt: nowUtc()
				});
				// Installs the catalog again, in the background, which moves the food names to their new store.
				if (previousVersion < NAMES_MOVED_IN_VERSION) await meta.delete('taxonomySeedVersion');
			});

		this.on('populate', (transaction) => {
			const timestamp = nowUtc();
			return transaction.table<MetaRecord, string>('meta').bulkPut([
				{ key: 'databaseVersion', value: CURRENT_DATABASE_VERSION, updatedAt: timestamp },
				{ key: 'contractVersion', value: 1, updatedAt: timestamp },
				{ key: 'deviceId', value: uuidv7(), updatedAt: timestamp },
				{ key: 'recoveryState', value: { state: 'ready' }, updatedAt: timestamp }
			]);
		});

		this.on('versionchange', () => {
			pauseLocalCommits(this.name, 'versionchange');
			this.close();
			publishLocalDatabaseEvent({ type: 'versionchange', databaseName: this.name });
		});
		this.on('blocked', () => {
			publishLocalDatabaseEvent({ type: 'blocked', databaseName: this.name });
		});
	}
}

export const openRecoveryDatabase = async (environment: string): Promise<Dexie> => {
	const database = new Dexie(getMaalDatabaseName(environment));
	await database.open();
	return database;
};

const readExistingNativeDatabaseVersion = async (name: string): Promise<number | null> => {
	if (!(await Dexie.exists(name))) return null;
	return new Promise<number>((resolve, reject) => {
		const request = indexedDB.open(name);
		request.onerror = () => reject(request.error);
		request.onsuccess = () => {
			const version = request.result.version;
			request.result.close();
			resolve(version);
		};
	});
};

/**
 * Opens this device's database. A new app version may bring thousands of foods and units. Pass
 * `waitForCatalog: false` to get the database at once and let them follow.
 */
export const openMaalDatabase = async (
	environment: string,
	{ waitForCatalog = true }: { waitForCatalog?: boolean } = {}
): Promise<MaalDatabase> => {
	const name = getMaalDatabaseName(environment);
	const existingNativeVersion = await readExistingNativeDatabaseVersion(name);
	if (existingNativeVersion !== null && existingNativeVersion > CURRENT_DATABASE_VERSION * 10) {
		throw new LocalMigrationError({
			operation: 'open local database',
			message: 'The local database uses a newer schema. Recovery is required.'
		});
	}
	const database = new MaalDatabase(environment);
	try {
		await database.open();
		const timestamp = nowUtc();
		await database.transaction('rw', database.meta, async () => {
			const existing = new Set((await database.meta.toCollection().primaryKeys()) as string[]);
			const records: MetaRecord[] = [];
			if (!existing.has('databaseVersion')) {
				records.push({
					key: 'databaseVersion',
					value: CURRENT_DATABASE_VERSION,
					updatedAt: timestamp
				});
			}
			if (!existing.has('contractVersion')) {
				records.push({ key: 'contractVersion', value: 1, updatedAt: timestamp });
			}
			if (!existing.has('deviceId')) {
				records.push({ key: 'deviceId', value: uuidv7(), updatedAt: timestamp });
			}
			if (!existing.has('recoveryState')) {
				records.push({ key: 'recoveryState', value: { state: 'ready' }, updatedAt: timestamp });
			}
			if (records.length > 0) await database.meta.bulkPut(records);
		});
		if (waitForCatalog) await installGlobalTaxonomySeed(database);
		else void catalogReady(database);
		return database;
	} catch {
		database.close();
		throw new LocalMigrationError({
			operation: 'open local database',
			message: 'The local database could not be migrated. Recovery is required.'
		});
	}
};

/**
 * Everything someone saves during the install waits for the batch before it, several times over.
 * Bigger batches install sooner, but on a slow computer a save then takes several times as long.
 */
const SEED_BATCH_ROWS = 100;

/**
 * Writes the rows this device lacks or holds differently, in batches, so the page stays responsive.
 * A new version of the app changes few rows, and every write makes the open views read again.
 */
const installRows = async <T extends { readonly id: string }>(
	table: Table<T, string>,
	rows: readonly T[]
): Promise<void> => {
	const stored = new Map((await table.toArray()).map((row) => [row.id, JSON.stringify(row)]));
	const changed = rows.filter((row) => stored.get(row.id) !== JSON.stringify(row));
	for (let start = 0; start < changed.length; start += SEED_BATCH_ROWS) {
		await table.bulkPut(changed.slice(start, start + SEED_BATCH_ROWS));
	}
};

/**
 * Stores the shipped names of one kind. Before version 3, each was a row among the names people add.
 * Those rows go in the same transaction, so a name is always in exactly one of the two stores.
 */
const installNames = <Names, Row>(
	database: MaalDatabase,
	kind: 'unit' | 'food',
	{ shipped, added }: { shipped: Table<Names, string>; added: Table<Row, string> },
	names: readonly Names[]
): Promise<void> =>
	database.transaction('rw', shipped, added, async () => {
		await shipped.bulkPut(names);
		await added.where('id').startsWith(seedAliasPrefix(kind)).delete();
	});

/**
 * Whether every food and unit this version of the app ships is on the device. A tab that is still on
 * an older version leaves a newer catalog alone.
 */
export const hasCurrentCatalog = async (database: MaalDatabase): Promise<boolean> =>
	Number((await database.meta.get('taxonomySeedVersion'))?.value) >= GLOBAL_TAXONOMY_SEED_VERSION;

const installUnits = async (database: MaalDatabase): Promise<void> => {
	if (await hasCurrentCatalog(database)) return;
	const seed = await import('$lib/domain/taxonomy/seed/units.js');
	await installRows(database.units, seed.GLOBAL_UNIT_SEED);
	await installNames(
		database,
		'unit',
		{ shipped: database.unitNames, added: database.unitAliases },
		seed.buildUnitNames()
	);
};

/** Call it after the units. It records the version last, so an interrupted install starts over. */
const installFoods = async (database: MaalDatabase): Promise<void> => {
	if (await hasCurrentCatalog(database)) return;
	// The seed holds thousands of names, so a device downloads it only to install it.
	const seed = await import('$lib/domain/taxonomy/seed/rows.js');
	await installRows(database.foods, seed.buildFoods());
	await installRows(database.foodWeights, seed.buildFoodWeights());
	await installNames(
		database,
		'food',
		{ shipped: database.foodNames, added: database.foodAliases },
		seed.buildFoodNames()
	);
	await database.meta.put({
		key: 'taxonomySeedVersion',
		value: GLOBAL_TAXONOMY_SEED_VERSION,
		updatedAt: nowUtc()
	});
};

/** Brings this device's catalog up to the one this version of the app ships. */
export const installGlobalTaxonomySeed = async (database: MaalDatabase): Promise<void> => {
	await installUnits(database);
	await installFoods(database);
};

type Install = { readonly units: Promise<void>; readonly catalog: Promise<void> };
const runningInstalls = new WeakMap<MaalDatabase, Install>();

/** Joins an install that is running, and retries one that failed. */
const installInBackground = (database: MaalDatabase): Install => {
	const running = runningInstalls.get(database);
	if (running) return running;
	const units = installUnits(database);
	const install: Install = {
		// `catalog` reports this failure too.
		units: units.catch(() => undefined),
		catalog: units
			.then(() => installFoods(database))
			.catch((error: unknown) => {
				console.warn('The foods and units are not installed yet.', error);
			})
			.finally(() => runningInstalls.delete(database))
	};
	runningInstalls.set(database, install);
	return install;
};

/**
 * Waits until the foods and units are on this device, which a new one downloads first. Never let a
 * person wait for it: a recipe save uses `linkRecipeFoods` for its foods. Offline, it goes on with
 * what is there.
 */
export const catalogReady = (database: MaalDatabase): Promise<void> =>
	installInBackground(database).catalog;

/** Like `catalogReady`, but does not wait for the foods. */
export const unitsReady = (database: MaalDatabase): Promise<void> =>
	installInBackground(database).units;
