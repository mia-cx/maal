import { ACCOUNT_DELETION_PENDING } from '$lib/domain/account-deletion.js';
import { pendingAccountDeletion } from '$lib/server/account-deletion/status.js';
import type { LiveWorkOSMembership } from '$lib/server/auth-slots/adapter.js';
import { authSlotAdapterFor } from '$lib/server/auth-slots/index.js';
import { expandWorkOSPermissions } from '$lib/domain/household/permissions.js';
import { householdEnablesRemoteService } from '$lib/server/billing/entitlement.js';
import {
	endAbsentMemberships,
	readStoredMemberships,
	type StoredMembership
} from '$lib/server/household-administration/memberships.js';
import { reportError } from '$lib/server/observability/report-error.js';

import {
	MCP_ACCESS_TOKEN_PREFIX,
	McpAuthenticationError,
	McpAuthorizationError,
	McpAuthorizationUnavailable,
	type McpEffectiveHousehold,
	type McpPrincipal
} from './contracts.js';
import { McpKeyRepository } from './keys.js';
import { mcpResource, PROTECTED_RESOURCE_METADATA_PATH } from './oauth/contracts.js';

interface D1CapabilityRow {
	household_id: string;
	membership_id: string;
	role_slug: string;
	permissions: string;
	status: string;
	billing_status: string | null;
	current_period_end: string | null;
	grace_until: string | null;
	deletion_state: string | null;
	stripe_subscription_id: string | null;
	stripe_cancellation_id: string | null;
}

export interface LiveMembershipProvider {
	listActiveMemberships(userId: string): Promise<readonly LiveWorkOSMembership[]>;
}

const PASTED_KEY = /^(?:[Bb]earer )?(mk_[A-Za-z0-9_-]{43})$/;
const ACCESS_TOKEN = /^[Bb]earer (mat_[A-Za-z0-9_-]{43})$/;

/**
 * Reads the access token or the pasted key. An access token comes only as `Authorization: Bearer`.
 * Clients let people choose the header for a key, so a key counts in any header but `Cookie`, as long
 * as it is the whole value. `Authorization` wins, and two different keys elsewhere are refused.
 */
const requestCredential = ({ headers }: Request): string => {
	const authorization = headers.get('authorization');
	const authorized = (ACCESS_TOKEN.exec(authorization ?? '') ??
		PASTED_KEY.exec(authorization ?? ''))?.[1];
	if (authorized) return authorized;

	const keys = new Set<string>();
	for (const [name, value] of headers) {
		const key = name === 'cookie' ? undefined : PASTED_KEY.exec(value)?.[1];
		if (key) keys.add(key);
	}
	const [key, ...others] = keys;
	if (key && others.length === 0) return key;
	throw new McpAuthenticationError({
		code: key || authorization !== null ? 'malformed_key' : 'missing_key'
	});
};

const stringArray = (encoded: string): readonly string[] => {
	try {
		const value: unknown = JSON.parse(encoded);
		return Array.isArray(value)
			? value.filter((item): item is string => typeof item === 'string')
			: [];
	} catch {
		return [];
	}
};

const remoteServiceEnabled = (
	row: D1CapabilityRow,
	live: LiveWorkOSMembership,
	now: string
): boolean =>
	householdEnablesRemoteService(
		{
			status: row.billing_status,
			currentPeriodEnd: row.current_period_end,
			graceUntil: row.grace_until,
			stripeSubscriptionId: row.stripe_subscription_id,
			deletionState: row.deletion_state,
			stripeCancellationId: row.stripe_cancellation_id
		},
		live.billingGrant,
		now
	);

const effectiveCapabilityRows = (
	rows: readonly D1CapabilityRow[],
	liveMemberships: readonly LiveWorkOSMembership[],
	now: string
): readonly D1CapabilityRow[] => {
	const liveByHousehold = new Map(liveMemberships.map((row) => [row.householdId, row]));
	return rows.filter((row) => {
		const live = liveByHousehold.get(row.household_id);
		return (
			live !== undefined &&
			row.status === 'active' &&
			row.membership_id === live.membershipId &&
			row.role_slug === live.roleSlug &&
			remoteServiceEnabled(row, live, now)
		);
	});
};

const loadCapabilityRows = async (
	database: D1Database,
	ownerUserId: string,
	liveMemberships: readonly LiveWorkOSMembership[]
): Promise<readonly D1CapabilityRow[]> => {
	if (liveMemberships.length === 0) return [];
	const placeholders = liveMemberships.map(() => '?').join(', ');
	return (
		await database
			.prepare(
				`SELECT hm.household_id, hm.membership_id, hm.role_slug, hm.permissions, hm.status,
				        bs.status AS billing_status, bs.current_period_end, bs.grace_until,
				        bs.stripe_subscription_id, hdr.state AS deletion_state,
				        hdr.stripe_cancellation_id
				 FROM household_memberships hm
				 LEFT JOIN billing_subscriptions bs ON bs.household_id = hm.household_id
				 LEFT JOIN household_deletion_requests hdr ON hdr.household_id = hm.household_id
				 WHERE hm.workos_user_id = ? AND hm.household_id IN (${placeholders})`
			)
			.bind(ownerUserId, ...liveMemberships.map(({ householdId }) => householdId))
			.all<D1CapabilityRow>()
	).results;
};

/**
 * The households an agent may reach for this person right now: they are a member, the household's plan
 * runs, and nobody is deleting it. Keys, access tokens, and the consent screen all use this check.
 */
export const mcpHouseholds = async (input: {
	database: D1Database;
	ownerUserId: string;
	liveMemberships: readonly LiveWorkOSMembership[];
	now: string;
}): Promise<readonly McpEffectiveHousehold[]> => {
	const rows = await loadCapabilityRows(input.database, input.ownerUserId, input.liveMemberships);
	const liveByHousehold = new Map(input.liveMemberships.map((row) => [row.householdId, row]));
	return effectiveCapabilityRows(rows, input.liveMemberships, input.now).flatMap((row) => {
		const live = liveByHousehold.get(row.household_id);
		if (!live) return [];
		const projectedPermissions = new Set(expandWorkOSPermissions(stringArray(row.permissions)));
		return {
			householdId: row.household_id,
			householdName: live.householdName,
			membershipId: row.membership_id,
			roleSlug: live.roleSlug,
			permissions: live.permissions.filter((permission) => projectedPermissions.has(permission))
		};
	});
};

export const assertMcpKeyManagementCapability = async (
	input: Parameters<typeof mcpHouseholds>[0]
): Promise<void> => {
	if ((await mcpHouseholds(input)).length === 0) {
		throw new McpAuthorizationError({ code: 'no_remote_service' });
	}
};

const membershipProviderFor = (environment: Env): LiveMembershipProvider => ({
	listActiveMemberships: (userId) => authSlotAdapterFor(environment).listActiveMemberships(userId)
});

/**
 * Decides who an agent works for and which households it reaches. When `shares` says that what the
 * request writes can also reach the person's other households, a membership that WorkOS no longer
 * lists ends first, as in a sync push (spec §4.3). When WorkOS doesn't answer, nothing ends.
 */
export const authorizeMcpRequest = async (input: {
	request: Request;
	environment: Env;
	now?: string;
	membershipProvider?: LiveMembershipProvider;
	/** Asked only once the key is good. */
	shares?: () => Promise<boolean>;
}): Promise<McpPrincipal> => {
	const credential = requestCredential(input.request);
	const now = input.now ?? new Date().toISOString();
	const repository = new McpKeyRepository(input.environment.DB);
	let key;
	try {
		key = credential.startsWith(MCP_ACCESS_TOKEN_PREFIX)
			? await repository.byAccessToken(
					credential,
					mcpResource(new URL(input.request.url).origin),
					now
				)
			: await repository.byRawKey(credential);
	} catch {
		throw new McpAuthorizationUnavailable({ code: 'd1_unavailable' });
	}
	if (!key || key.revokedAt !== null || (key.expiresAt !== null && key.expiresAt <= now)) {
		throw new McpAuthenticationError({ code: 'invalid_key' });
	}
	let deletion;
	try {
		await repository.touch(key.id, now);
		deletion = await pendingAccountDeletion(input.environment.DB, key.ownerUserId);
	} catch {
		throw new McpAuthorizationUnavailable({ code: 'd1_unavailable' });
	}
	if (deletion) throw new McpAuthorizationError({ code: ACCOUNT_DELETION_PENDING });

	const database = input.environment.DB;
	const workosUserId = key.ownerUserId;
	let stored: readonly StoredMembership[];
	try {
		stored = (await input.shares?.())
			? await readStoredMemberships(database, { workosUserId })
			: [];
	} catch {
		throw new McpAuthorizationUnavailable({ code: 'd1_unavailable' });
	}
	let liveMemberships: readonly LiveWorkOSMembership[];
	try {
		liveMemberships = await (
			input.membershipProvider ?? membershipProviderFor(input.environment)
		).listActiveMemberships(key.ownerUserId);
	} catch {
		throw new McpAuthorizationUnavailable({ code: 'workos_unavailable' });
	}

	let households: readonly McpEffectiveHousehold[];
	try {
		await endAbsentMemberships(
			database,
			stored,
			liveMemberships.map(({ householdId }) => ({ householdId, workosUserId })),
			now
		);
		households = await mcpHouseholds({
			database,
			ownerUserId: workosUserId,
			liveMemberships,
			now
		});
	} catch {
		throw new McpAuthorizationUnavailable({ code: 'd1_unavailable' });
	}

	const selected = new Set(key.selectedHouseholdIds);
	const effectiveHouseholds = households.filter(
		({ householdId }) => key.grantMode === 'all' || selected.has(householdId)
	);
	if (effectiveHouseholds.length === 0) {
		throw new McpAuthorizationError({ code: 'no_remote_service' });
	}
	return {
		keyId: key.id,
		ownerUserId: key.ownerUserId,
		scopes: key.scopes,
		effectiveHouseholds,
		authenticatedAt: now
	};
};

/** Tells a client that can't sign in how to use a key instead. */
const MCP_BEARER_AUTHENTICATION = {
	type: 'bearer',
	scheme: 'Bearer',
	header: 'Authorization',
	format: 'Authorization: Bearer <Maal MCP key>',
	instructions:
		'Create a Maal MCP key in Settings → MCP keys, then use it as a bearer token. Any other header works too.'
} as const;

/** What the person can do about a refusal. Clients show this text as it is. */
const refusalHelp = (code: McpAuthorizationError['code'], origin: string): string =>
	code === 'account_deletion_pending'
		? `This Maal account is being deleted. Restore it at ${origin}/settings/account to use this agent again.`
		: `This agent has no household it can use. Either the Maal plan ended, which you can restart at ${origin}/subscribe, or you left the household. If you left it, connect the agent again and choose another household.`;

/** Answers a refused request. A 401 also says where a client can sign in. */
export const mcpAuthorizationResponse = (cause: unknown, origin: string): Response => {
	if (cause instanceof McpAuthenticationError) {
		const metadata = `${origin}${PROTECTED_RESOURCE_METADATA_PATH}/mcp`;
		return Response.json(
			{ error: 'invalid_mcp_key', authentication: MCP_BEARER_AUTHENTICATION },
			{
				status: 401,
				headers: {
					'cache-control': 'no-store',
					'www-authenticate': `Bearer realm="Maal MCP", error="invalid_token", resource_metadata="${metadata}"`
				}
			}
		);
	}
	if (cause instanceof McpAuthorizationError) {
		return Response.json(
			{ error: cause.code, error_description: refusalHelp(cause.code, origin) },
			{ status: 403, headers: { 'cache-control': 'no-store' } }
		);
	}
	reportError(cause);
	return Response.json(
		{ error: 'mcp_authorization_unavailable' },
		{ status: 503, headers: { 'cache-control': 'no-store' } }
	);
};
