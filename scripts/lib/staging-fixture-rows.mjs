const sql = (value) => `'${String(value).replaceAll("'", "''")}'`;

/** No IDs match no rows, so a run that stopped early never deletes everything. */
const among = (column, values) =>
	values?.length ? `${column} IN (${values.map(sql).join(', ')})` : null;

const anyOf = (...conditions) => {
	const known = conditions.filter((condition) => condition !== null);
	return known.length > 0 ? known.map((condition) => `(${condition})`).join(' OR ') : '0';
};

/** The name the proof's assistant registers with. The nonce ties its row to this run. */
export const proofClientName = (nonce) => `Maal staging proof ${nonce}`;

/** Tables no proof account writes to. The prices are one row that every visitor shares. */
export const TABLES_WITHOUT_FIXTURES = ['public_prices'];

/**
 * The rows a staging proof run leaves in D1, as `[table, condition]` in the order they are deleted.
 * Every condition names an ID or name that this run made. Rows of tables that aren't listed go with
 * their parent. `tests/unit/staging-fixture-rows-d1.spec.ts` checks both against the migrations.
 */
export const fixtureRows = (created) => {
	const { userIds, householdIds, customerIds, subscriptionIds, pictureIds } = created;
	const ofUser = (column) => among(column, userIds);
	const ofHousehold = (column = 'household_id') => among(column, householdIds);
	const ofAudience = [
		userIds?.length ? `audience_kind = 'user' AND ${ofUser('audience_id')}` : null,
		householdIds?.length ? `audience_kind = 'household' AND ${ofHousehold('audience_id')}` : null
	];
	const ofStripe = [
		among('stripe_customer_id', customerIds),
		among('stripe_subscription_id', subscriptionIds)
	];
	const ofCatalog = anyOf(ofUser('submitted_by_user_id'), ofHousehold());
	return [
		[
			'stripe_events',
			anyOf(
				among('stripe_event_id', created.stripeEventIds),
				among('stripe_subscription_id', subscriptionIds)
			)
		],
		['sync_mutation_receipts', anyOf(...ofAudience)],
		['sync_tombstones', anyOf(...ofAudience)],
		['sync_entity_versions', anyOf(...ofAudience)],
		['sync_scope_state', anyOf(...ofAudience)],
		['sync_changes', anyOf(...ofAudience, ofUser('actor_user_id'))],
		['sync_devices', anyOf(ofUser('workos_user_id'))],
		['billing_trial_claims', anyOf(ofUser('workos_user_id'), ofHousehold(), ...ofStripe)],
		['billing_audit_events', anyOf(ofUser('actor_user_id'), ofHousehold())],
		['billing_subscriptions', anyOf(ofHousehold(), ...ofStripe)],
		['household_deletion_requests', anyOf(ofHousehold())],
		['account_deletion_requests', anyOf(ofUser('workos_user_id'))],
		['mcp_oauth_answers', anyOf(among('request_id', created.connectRequestIds))],
		[
			'mcp_oauth_clients',
			anyOf(created.nonce ? `name = ${sql(proofClientName(created.nonce))}` : null)
		],
		['mcp_key_households', anyOf(ofHousehold())],
		['mcp_keys', anyOf(ofUser('owner_user_id'))],
		['household_pictures', anyOf(ofHousehold(), ofUser('owner_user_id'))],
		['pictures', anyOf(among('id', pictureIds), ofUser('owner_user_id'))],
		['meal_check_ins', anyOf(ofUser('reporter_user_id'), ofHousehold())],
		['meals', anyOf(ofHousehold())],
		['recipe_versions', anyOf(ofUser('owner_user_id'))],
		['recipes', anyOf(ofUser('owner_user_id'), ofHousehold('saved_from_household_id'))],
		['household_appliances', anyOf(ofHousehold())],
		['household_invites', anyOf(ofHousehold(), ofUser('created_by_user_id'))],
		['referrals', anyOf(ofUser('inviter_user_id'), ofUser('invited_user_id'))],
		['household_membership_mutation_locks', anyOf(ofHousehold())],
		['household_memberships', anyOf(ofHousehold(), ofUser('workos_user_id'))],
		['household_food_display_overrides', anyOf(ofHousehold())],
		['household_unit_display_overrides', anyOf(ofHousehold())],
		['user_food_display_overrides', anyOf(ofUser('workos_user_id'))],
		['user_food_preferences', anyOf(ofUser('workos_user_id'))],
		['user_unit_display_overrides', anyOf(ofUser('workos_user_id'))],
		['food_weights', ofCatalog],
		['food_aliases', ofCatalog],
		['unit_aliases', ofCatalog],
		['foods', ofCatalog],
		['units', ofCatalog],
		['households', anyOf(ofHousehold())],
		['users', anyOf(ofUser('workos_user_id'))]
	];
};

export const deleteFixtureRowsSql = (created) =>
	fixtureRows(created)
		.map(([table, condition]) => `DELETE FROM ${table} WHERE ${condition}`)
		.join('; ');

/** Scalar subqueries, not UNION ALL: remote D1 rejects a compound SELECT with this many terms. */
export const countFixtureRowsSql = (created) =>
	`SELECT ${fixtureRows(created)
		.map(([table, condition]) => `(SELECT COUNT(*) FROM ${table} WHERE ${condition})`)
		.join(' + ')} AS count`;
