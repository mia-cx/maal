import { Data } from 'effect';

import { isGroceryEntityKind } from '$lib/domain/groceries/schema.js';
import { isCatalogEntityKind } from '$lib/domain/taxonomy/schema.js';

import {
	householdPermissionValues,
	type HouseholdPermission,
	type Membership
} from './contracts.js';

/**
 * Migration only: permission strings that prototype WorkOS roles may still carry. Delete these
 * entries once no staging or production role definition uses them.
 */
const legacyPermissionGrants: ReadonlyArray<readonly [string, readonly HouseholdPermission[]]> = [
	['household:manage', householdPermissionValues],
	['household:meals:attend', ['meals:read']],
	['household:meals:manage', ['recipes:read', 'recipes:write', 'meals:read', 'meals:write']]
];

const permissionGrants = new Map<string, readonly HouseholdPermission[]>([
	...householdPermissionValues.map((permission) => [permission, [permission]] as const),
	// As in the prototype, managing the household implies every other permission.
	['households:write', householdPermissionValues],
	...legacyPermissionGrants
]);

/**
 * Expands the permission strings on WorkOS roles into the household permissions Maal checks.
 * Every WorkOS ingestion point runs this before storing or checking permissions. Strings without a
 * grant drop, including WorkOS-only ones like `check_ins:*` and `food_profile:*` that MCP key scopes
 * cover instead. The result follows `householdPermissionValues` order and is idempotent.
 */
export const expandWorkOSPermissions = (
	workosPermissions: readonly string[]
): HouseholdPermission[] => {
	const granted = new Set(
		workosPermissions.flatMap((permission) => permissionGrants.get(permission) ?? [])
	);
	return householdPermissionValues.filter((permission) => granted.has(permission));
};

export class CachedPermissionDenied extends Data.TaggedError('CachedPermissionDenied')<{
	readonly householdId: string;
	readonly permission: HouseholdPermission;
	readonly reason: 'membershipMissing' | 'membershipInactive' | 'permissionMissing';
}> {
	override get message(): string {
		return 'Your role in this household doesn’t allow this change.';
	}
}

/**
 * The permission a member needs to change a household record of this kind. The Worker refuses by it,
 * and so do this device's commands. Whoever plans the meals also shops for them (spec §5.6) and adds
 * the foods and units the household keeps for them (spec §5.5); everything else takes someone who
 * manages the household.
 */
export const householdWritePermission = (entityKind: string): 'meals:write' | 'households:write' =>
	entityKind === 'meal' ||
	entityKind === 'meal_check_in' ||
	isGroceryEntityKind(entityKind) ||
	isCatalogEntityKind(entityKind)
		? 'meals:write'
		: 'households:write';

export const hasCachedPermission = (
	membership: Membership | undefined,
	permission: HouseholdPermission
): boolean => membership?.status === 'active' && membership.permissions.includes(permission);

export const requireCachedPermission = (
	membership: Membership | undefined,
	householdId: string,
	permission: HouseholdPermission
): Membership => {
	if (!membership) {
		throw new CachedPermissionDenied({ householdId, permission, reason: 'membershipMissing' });
	}
	if (membership.status !== 'active') {
		throw new CachedPermissionDenied({ householdId, permission, reason: 'membershipInactive' });
	}
	if (!membership.permissions.includes(permission)) {
		throw new CachedPermissionDenied({ householdId, permission, reason: 'permissionMissing' });
	}
	return membership;
};
