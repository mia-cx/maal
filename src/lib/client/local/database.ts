import Dexie, { type Table } from 'dexie';
import { uuidv7 } from 'uuidv7';

import { LocalMigrationError } from '$lib/domain/contracts/errors.js';
import {
	GLOBAL_FOOD_ALIAS_SEED,
	GLOBAL_FOOD_SEED,
	GLOBAL_FOOD_WEIGHT_SEED,
	GLOBAL_TAXONOMY_SEED_VERSION,
	GLOBAL_UNIT_ALIAS_SEED,
	GLOBAL_UNIT_SEED,
	validateGlobalTaxonomySeed
} from '$lib/domain/taxonomy/global-seed.js';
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

/** Version 2 adds uploaded pictures and the indexes that find the records using them. */
export const CURRENT_DATABASE_VERSION = 2 as const;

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
	units: '&id,submittedByUserId',
	unitAliases: '&id,submittedByUserId',
	foods: '&id,submittedByUserId',
	foodAliases: '&id,submittedByUserId',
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

/**
 * `maal-v1` databases belong to pre-launch staging builds, whose version numbers are higher than
 * this one's. The app never opens or deletes them.
 */
export const getMaalDatabaseName = (environment: string): string => {
	const normalized = environment.trim();
	if (normalized.length === 0 || normalized.includes(':')) {
		throw new TypeError('The database environment must be a non-empty name without a colon.');
	}
	return `maal-v2:${normalized}`;
};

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
	pictures!: Table<PictureRecord, string>;
	foods!: Table<Food, string>;
	foodAliases!: Table<FoodAlias, string>;
	foodWeights!: Table<FoodWeight, string>;
	units!: Table<Unit, string>;
	unitAliases!: Table<UnitAlias, string>;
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
			.upgrade((transaction) =>
				transaction.table<MetaRecord, string>('meta').put({
					key: 'databaseVersion',
					value: CURRENT_DATABASE_VERSION,
					updatedAt: nowUtc()
				})
			);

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

export const openMaalDatabase = async (environment: string): Promise<MaalDatabase> => {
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
		await installGlobalTaxonomySeed(database);
		return database;
	} catch {
		database.close();
		throw new LocalMigrationError({
			operation: 'open local database',
			message: 'The local database could not be migrated. Recovery is required.'
		});
	}
};

export const installGlobalTaxonomySeed = async (database: MaalDatabase): Promise<void> => {
	validateGlobalTaxonomySeed();
	await database.transaction(
		'rw',
		[
			database.meta,
			database.units,
			database.unitAliases,
			database.foods,
			database.foodAliases,
			database.foodWeights
		],
		async () => {
			const current = await database.meta.get('taxonomySeedVersion');
			if (current?.value === GLOBAL_TAXONOMY_SEED_VERSION) return;
			await database.units.bulkPut([...GLOBAL_UNIT_SEED]);
			await database.unitAliases.bulkPut([...GLOBAL_UNIT_ALIAS_SEED]);
			await database.foods.bulkPut([...GLOBAL_FOOD_SEED]);
			await database.foodAliases.bulkPut([...GLOBAL_FOOD_ALIAS_SEED]);
			await database.foodWeights.bulkPut([...GLOBAL_FOOD_WEIGHT_SEED]);
			await database.meta.put({
				key: 'taxonomySeedVersion',
				value: GLOBAL_TAXONOMY_SEED_VERSION,
				updatedAt: nowUtc()
			});
		}
	);
};
