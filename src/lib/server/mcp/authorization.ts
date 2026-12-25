import { ACCOUNT_DELETION_PENDING } from '$lib/domain/account-deletion.js';
import { pendingAccountDeletion } from '$lib/server/account-deletion/status.js';
import type { LiveWorkOSMembership } from '$lib/server/auth-slots/adapter.js';
import { authSlotAdapterFor } from '$lib/server/auth-slots/index.js';
import { expandWorkOSPermissions } from '$lib/domain/household/permissions.js';
import { subscriptionEnablesRemoteService } from '$lib/server/billing/entitlement.js';

import {
	MCP_KEY_PREFIX,
	McpAuthenticationError,
	McpAuthorizationError,
	McpAuthorizationUnavailable,
	type McpEffectiveHousehold,
	type McpPrincipal
} from './contracts.js';
import { McpKeyRepository } from './keys.js';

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

const bearerKey = (request: Request): string => {
	const value = request.headers.get('authorization');
	if (value === null) throw new McpAuthenticationError({ code: 'missing_key' });
	const match = /^Bearer (mk_[A-Za-z0-9_-]{43})$/.exec(value);
	if (!match?.[1]?.startsWith(MCP_KEY_PREFIX)) {
		throw new McpAuthenticationError({ code: 'malformed_key' });
	}
	return match[1];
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

const planAllowsRemote = (row: D1CapabilityRow, now: string): boolean =>
	subscriptionEnablesRemoteService(
		{
			status: row.billing_status,
			currentPeriodEnd: row.current_period_end,
			graceUntil: row.grace_until
		},
		now
	);

const deletionAllowsRemote = (row: D1CapabilityRow): boolean =>
	row.deletion_state === null ||
	(row.deletion_state === 'recovered' &&
		row.stripe_subscription_id !== null &&
		(row.stripe_cancellation_id === null ||
			row.stripe_subscription_id !== row.stripe_cancellation_id));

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
			planAllowsRemote(row, now) &&
			deletionAllowsRemote(row)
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

export const assertMcpKeyManagementCapability = async (input: {
	database: D1Database;
	ownerUserId: string;
	liveMemberships: readonly LiveWorkOSMembership[];
	now: string;
}): Promise<void> => {
	const rows = await loadCapabilityRows(input.database, input.ownerUserId, input.liveMemberships);
	if (effectiveCapabilityRows(rows, input.liveMemberships, input.now).length === 0) {
		throw new McpAuthorizationError({ code: 'no_remote_service' });
	}
};

const membershipProviderFor = (environment: Env): LiveMembershipProvider => ({
	listActiveMemberships: (userId) => authSlotAdapterFor(environment).listActiveMemberships(userId)
});

export const authorizeMcpRequest = async (input: {
	request: Request;
	environment: Env;
	now?: string;
	membershipProvider?: LiveMembershipProvider;
}): Promise<McpPrincipal> => {
	const rawKey = bearerKey(input.request);
	const now = input.now ?? new Date().toISOString();
	const repository = new McpKeyRepository(input.environment.DB);
	let key;
	try {
		key = await repository.byRawKey(rawKey);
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

	let liveMemberships: readonly LiveWorkOSMembership[];
	try {
		liveMemberships = await (
			input.membershipProvider ?? membershipProviderFor(input.environment)
		).listActiveMemberships(key.ownerUserId);
	} catch {
		throw new McpAuthorizationUnavailable({ code: 'workos_unavailable' });
	}
	if (liveMemberships.length === 0) {
		throw new McpAuthorizationError({ code: 'no_remote_service' });
	}

	let rows: readonly D1CapabilityRow[];
	try {
		rows = await loadCapabilityRows(input.environment.DB, key.ownerUserId, liveMemberships);
	} catch {
		throw new McpAuthorizationUnavailable({ code: 'd1_unavailable' });
	}

	const liveByHousehold = new Map(liveMemberships.map((row) => [row.householdId, row]));
	const selected = new Set(key.selectedHouseholdIds);
	const effectiveHouseholds: McpEffectiveHousehold[] = [];
	for (const row of effectiveCapabilityRows(rows, liveMemberships, now)) {
		const live = liveByHousehold.get(row.household_id);
		if (!live) continue;
		if (key.grantMode === 'selected' && !selected.has(row.household_id)) continue;
		const projectedPermissions = new Set(expandWorkOSPermissions(stringArray(row.permissions)));
		effectiveHouseholds.push({
			householdId: row.household_id,
			householdName: live.householdName,
			membershipId: row.membership_id,
			roleSlug: live.roleSlug,
			permissions: live.permissions.filter((permission) => projectedPermissions.has(permission))
		});
	}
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

/** Tells an MCP client without a valid key how to authenticate, as the prototype did. */
const MCP_BEARER_AUTHENTICATION = {
	type: 'bearer',
	scheme: 'Bearer',
	header: 'Authorization',
	format: 'Authorization: Bearer <Maal MCP key>',
	instructions: 'Create a Maal MCP key in Settings → MCP keys, then use it as a bearer token.'
} as const;

export const mcpAuthorizationResponse = (cause: unknown): Response => {
	if (cause instanceof McpAuthenticationError) {
		return Response.json(
			{ error: 'invalid_mcp_key', authentication: MCP_BEARER_AUTHENTICATION },
			{
				status: 401,
				headers: {
					'cache-control': 'no-store',
					'www-authenticate': 'Bearer realm="Maal MCP", error="invalid_token"'
				}
			}
		);
	}
	if (cause instanceof McpAuthorizationError) {
		return Response.json(
			{ error: cause.code },
			{ status: 403, headers: { 'cache-control': 'no-store' } }
		);
	}
	return Response.json(
		{ error: 'mcp_authorization_unavailable' },
		{ status: 503, headers: { 'cache-control': 'no-store' } }
	);
};
