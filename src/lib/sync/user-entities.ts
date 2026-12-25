import { Schema } from 'effect';

import type { AggregateStoreName } from '$lib/client/local/commands.js';
import { LocalDecodeError } from '$lib/domain/contracts/errors.js';
import { StoredRecipeSchema } from '$lib/domain/recipes/schema.js';
import { RECIPE_CONFLICT_GROUPS } from '$lib/domain/recipes/schema.js';
import { RecipeVersionSchema } from '$lib/domain/recipes/versions.js';
import {
	FoodAliasSchema,
	FoodSchema,
	FoodWeightSchema,
	UnitAliasSchema,
	UnitSchema,
	UserFoodDisplayPreferenceSchema,
	UserFoodPreferenceSchema,
	UserUnitDisplayPreferenceSchema
} from '$lib/domain/taxonomy/schema.js';

import type { UserSyncEntityKind } from './contracts.js';

export interface UserSyncEntityDescriptor {
	readonly store: AggregateStoreName;
	readonly schema: Schema.Schema.AnyNoContext;
	readonly conflictGroups: readonly string[];
	/**
	 * The fields only one record can have the same, on a device and in D1. Two devices that make such a
	 * record while apart give it two IDs, and sync merges them (spec §8.2). In the order of the index.
	 */
	readonly uniqueKey?: readonly string[];
}

export const USER_SYNC_ENTITY_DESCRIPTORS = {
	recipe: { store: 'recipes', schema: StoredRecipeSchema, conflictGroups: RECIPE_CONFLICT_GROUPS },
	/** Immutable and insert-only (spec §5.2): its one group is written once. */
	recipeVersion: { store: 'recipeVersions', schema: RecipeVersionSchema, conflictGroups: ['row'] },
	unit: { store: 'units', schema: UnitSchema, conflictGroups: ['row'] },
	unitAlias: { store: 'unitAliases', schema: UnitAliasSchema, conflictGroups: ['row'] },
	food: { store: 'foods', schema: FoodSchema, conflictGroups: ['row'] },
	foodAlias: { store: 'foodAliases', schema: FoodAliasSchema, conflictGroups: ['row'] },
	foodWeight: { store: 'foodWeights', schema: FoodWeightSchema, conflictGroups: ['row'] },
	userFoodPreference: {
		store: 'userFoodPreferences',
		schema: UserFoodPreferenceSchema,
		conflictGroups: ['row'],
		uniqueKey: ['workosUserId', 'foodId']
	},
	userFoodDisplayPreference: {
		store: 'userFoodDisplayPreferences',
		schema: UserFoodDisplayPreferenceSchema,
		conflictGroups: ['row'],
		uniqueKey: ['workosUserId', 'foodId', 'locale']
	},
	userUnitDisplayPreference: {
		store: 'userUnitDisplayPreferences',
		schema: UserUnitDisplayPreferenceSchema,
		conflictGroups: ['row'],
		uniqueKey: ['workosUserId', 'locale', 'preferredUnitId']
	}
} as const satisfies Record<UserSyncEntityKind, UserSyncEntityDescriptor>;

export interface DecodedUserSyncAggregate {
	readonly entityKind: UserSyncEntityKind;
	readonly entityId: string;
	readonly store: AggregateStoreName;
	readonly aggregate: Record<string, unknown> & {
		readonly id: string;
		readonly revision: number;
		readonly updatedAt: string;
		readonly deletedAt: string | null;
	};
}

/** The user whose audience an aggregate syncs in: its owner, or the submitter of a catalog row. */
export const userSyncOwner = (aggregate: Record<string, unknown>): unknown =>
	aggregate.ownerUserId ?? aggregate.workosUserId ?? aggregate.submittedByUserId;

/**
 * True when this device syncs a stored row for the user. A catalog row leaves their audience once it
 * is in production: from then on it ships with the app (spec §5.5).
 */
export const syncsForUser = (row: Record<string, unknown>, workosUserId: string): boolean =>
	userSyncOwner(row) === workosUserId && row.status !== 'in_production';

export const decodeUserSyncAggregate = (
	entityKind: UserSyncEntityKind,
	entityId: string,
	ownerUserId: string,
	input: unknown
): DecodedUserSyncAggregate => {
	const descriptor = USER_SYNC_ENTITY_DESCRIPTORS[entityKind];
	try {
		const schema: Schema.Schema.AnyNoContext = descriptor.schema;
		const aggregate = Schema.decodeUnknownSync(schema)(input) as Record<string, unknown> & {
			id: string;
			revision: number;
			updatedAt: string;
			deletedAt: string | null;
		};
		const aggregateOwner = userSyncOwner(aggregate);
		if (aggregate.id !== entityId || aggregateOwner !== ownerUserId)
			throw new Error('owner mismatch');
		return { entityKind, entityId, store: descriptor.store, aggregate };
	} catch {
		throw new LocalDecodeError({
			operation: `decode synchronized ${entityKind}`,
			message: 'Remote user data did not match its complete aggregate contract.'
		});
	}
};

export const isAllowedUserConflictGroup = (
	entityKind: UserSyncEntityKind,
	group: string
): boolean =>
	(USER_SYNC_ENTITY_DESCRIPTORS[entityKind].conflictGroups as readonly string[]).includes(group);

export const readConflictGroupsForMutation = (
	aggregate: Record<string, unknown>,
	mutationId: string,
	fallback: string
): readonly string[] => {
	const clocks = aggregate.conflictClocks;
	if (typeof clocks !== 'object' || clocks === null || Array.isArray(clocks)) return [fallback];
	const groups = Object.entries(clocks)
		.filter(([, value]) => {
			if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
			return (value as { mutationId?: unknown }).mutationId === mutationId;
		})
		.map(([group]) => group);
	return groups.length > 0 ? groups : [fallback];
};
