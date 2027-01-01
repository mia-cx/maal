import type { ConflictClocks, ScopeKind, UtcInstant } from '$lib/domain/contracts/primitives.js';
import type { BillingCapability } from '$lib/domain/billing/contracts.js';
import type { PlanGrant } from '$lib/domain/billing/grants.js';
import type {
	Household,
	HouseholdAppliance,
	HouseholdInviteSummary,
	Membership,
	Profile
} from '$lib/domain/household/contracts.js';

export interface MetaRecord {
	key: string;
	value: unknown;
	updatedAt: UtcInstant;
}

export type ProfileRecord = Profile;

export interface AuthSlotRecord {
	authSlotId: string;
	profileId: string;
	workosUserId: string;
	sessionState: 'authenticated' | 'reauthRequired' | 'revoked';
	featureFlags?: readonly string[];
	/**
	 * The WorkOS grants of the Maal plan this person has, by household. They live here because a grant is
	 * personal: `billingCapabilities` holds the household's subscription, shared by every profile.
	 * A grant has no expiry; the Worker checks every request, and a refusal removes it.
	 */
	planGrants?: Readonly<Record<string, PlanGrant>>;
	/** What the Worker said at the last sign-in or launch. See `AuthenticatedAuthSlotMetadata`. */
	paysForPlan?: boolean;
	lastRefreshedAt: UtcInstant | null;
	lastVerifiedAt: UtcInstant | null;
	nextRetryAt: UtcInstant | null;
	retryCount: number;
	/** Until when the account can be restored. Set while it is being deleted, and kept afterwards. */
	accountRecoverableUntil?: UtcInstant;
}

export type HouseholdRecord = Household;

export type MembershipRecord = Membership;

export type HouseholdInviteRecord = HouseholdInviteSummary;

export type HouseholdApplianceRecord = HouseholdAppliance;

export interface UserAttributionRecord {
	workosUserId: string;
	displayName: string;
	email?: string | null;
	profilePictureUrl: string | null;
}

export interface LocalStoreRecord {
	[key: string]: unknown;
	id: string;
}

export interface LocalAggregateRecord extends LocalStoreRecord {
	schemaVersion: number;
	revision: number;
	createdAt: UtcInstant;
	updatedAt: UtcInstant;
	deletedAt: UtcInstant | null;
	conflictClocks: ConflictClocks;
	ownerUserId?: string;
	householdId?: string;
	date?: string | null;
	status?: string;
	sortOrder?: number | null;
	reporterUserId?: string;
	mealId?: string | null;
	searchTokens?: string[];
}

/** An uploaded picture, already made smaller. Recipes and meals refer to it by address. */
export interface PictureRecord {
	readonly id: string;
	readonly blob: Blob;
	readonly createdAt: UtcInstant;
	/** Whose upload to the server is still to come. Absent once the server has the picture. */
	readonly uploadUserId?: string;
}

export type BillingCapabilityRecord = BillingCapability;

export interface McpKeySummaryRecord extends LocalStoreRecord {
	ownerUserId: string;
	label: string;
	preset: 'read_only_planner' | 'meal_planner' | 'full_access' | null;
	grantMode: 'all' | 'selected';
	scopes: readonly string[];
	selectedHouseholdIds: readonly string[];
	householdScope:
		| { readonly kind: 'all' }
		| { readonly kind: 'households'; readonly householdIds: readonly string[] };
	createdAt: UtcInstant;
	expiresAt: UtcInstant | null;
	revokedAt: UtcInstant | null;
	lastUsedAt: UtcInstant | null;
	/** Missing on records saved before agents could sign in. */
	signedIn?: boolean;
}

export type OutboxStatus = 'pending' | 'sending' | 'quarantined' | 'acknowledged' | 'rejected';

export interface OutboxRecord {
	[key: string]: unknown;
	mutationId: string;
	authSlotId: string;
	scopeKind: ScopeKind;
	scopeId: string;
	status: OutboxStatus;
	occurredAt: UtcInstant;
	aggregateId: string;
	entityKind: string;
	conflictGroup: string;
	operation: 'upsert' | 'delete';
	originDeviceId: string;
	payload: unknown;
	nextAttemptAt: UtcInstant;
	attempts: number;
	/** How often the server refused it because it names something the server doesn't have (spec §8.6). */
	missing?: number;
	/** Set on a change the person didn't make by itself. Nobody is told when the server refuses it. */
	withoutNotice?: true;
	/** The record to send, for a row that doesn't send what its store holds now. */
	snapshot?: unknown;
	authoritativeSnapshot?: unknown;
	/** Why the server or the coordinator refused this row; set with status `rejected`. */
	rejectionCode?: string;
	/** When the person dismissed the notice for this rejected row (spec §8.6). */
	rejectionSeenAt?: UtcInstant;
}

/** A deleted record that a recent edit brought back, until this device opens it (spec §8.5). */
export interface ReinstatementRecord {
	entityKind: string;
	entityId: string;
	reinstatedAt: UtcInstant;
}

export type SyncScopeState = 'idle' | 'syncing' | 'blocked' | 'bootstrapRequired';

export interface SyncScopeRecord {
	scopeKind: ScopeKind;
	scopeId: string;
	cursor: number | null;
	bootstrapGeneration: number | null;
	retainedFloor: number | null;
	state: SyncScopeState;
	leaseOwner: string | null;
	leaseExpiresAt: UtcInstant | null;
	lastSuccessAt: UtcInstant | null;
	lastErrorCode: string | null;
}

export interface BackfillCheckpointRecord {
	scopeKind: ScopeKind;
	scopeId: string;
	entityKind: string;
	priorityBoundary: string | null;
	lastAggregateId: string | null;
	processedCount: number;
	state: 'pending' | 'running' | 'complete';
	lastAttemptAt?: UtcInstant | null;
}

export interface UiStateRecord {
	key: string;
	value: unknown;
}

export interface RemoteProjectionMetaRecord {
	key: string;
	refreshedAt: UtcInstant | null;
	decodeVersion: number;
	value: unknown;
}
