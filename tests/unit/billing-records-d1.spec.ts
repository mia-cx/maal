import type { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { BillingRepository } from '$lib/server/billing/index.js';
import { cleanBillingRecords } from '$lib/server/maintenance/billing-records.js';

import { createMcpTestDatabase } from './mcp-test-helpers.js';

/** Alice deleted her account. Bob still has his, and so does the household they shared. */
const alice = 'user_alice';
const bob = 'user_bob';
const home = 'org_home';
const gone = 'org_gone';
const paidAt = '2026-12-31T23:00:00.000Z';
/** The last night of the 7 years after 2026, and the first one after it. */
const lastNight = '2033-12-31T03:17:00.000Z';
const nightAfter = '2034-01-01T03:17:00.000Z';

let miniflare: Miniflare;
let database: D1Database;
let repository: BillingRepository;

beforeEach(async () => {
	({ miniflare, database } = await createMcpTestDatabase());
	repository = new BillingRepository(database);
	await database.prepare('INSERT INTO users (workos_user_id) VALUES (?)').bind(bob).run();
	await database.prepare('INSERT INTO households (household_id) VALUES (?)').bind(home).run();
});

afterEach(async () => {
	await miniflare.dispose();
});

const startTrial = async (workosUserId: string, householdId: string) => {
	const id = `claim_${householdId}`;
	await repository.reserveTrial({ id, workosUserId, householdId, reservedAt: paidAt });
	await database
		.prepare(`UPDATE billing_trial_claims SET state = 'started', started_at = reserved_at`)
		.run();
};

const withdraw = async (subscriptionId: string, householdId: string, workosUserId: string) => {
	const withdrawal = { subscriptionId, householdId, submittedAt: paidAt, refundFrom: 1 };
	await repository.recordWithdrawal(withdrawal, workosUserId);
	await repository.finishWithdrawal({
		withdrawal,
		refund: { amountMinor: 500, currency: 'eur' },
		settledAt: paidAt
	});
};

const audit = (
	idempotencyKey: string,
	eventType: string,
	householdId: string,
	safeDetails: Record<string, string> = {}
) =>
	repository.audit({
		idempotencyKey,
		eventType,
		householdId,
		actorUserId: alice,
		occurredAt: paidAt,
		safeDetails
	});

const rows = async (table: string) =>
	(await database.prepare(`SELECT * FROM ${table}`).all()).results;

describe('billing records of someone who deleted their account', () => {
	test('lose the person, and still stop a second trial of the household', async () => {
		await startTrial(alice, home);
		await startTrial(bob, gone);

		await cleanBillingRecords(database, lastNight);

		expect(JSON.stringify(await rows('billing_trial_claims'))).not.toContain(alice);
		expect(await repository.trialClaimAvailability('user_new', home)).toBe(
			'household_already_claimed'
		);
		// Bob has an account, so his trial counts, also now that its household is gone.
		expect(await repository.trialClaimAvailability(bob, 'org_new')).toBe('user_already_claimed');

		await database.prepare('DELETE FROM households').run();
		await database.prepare('DELETE FROM users').run();
		await cleanBillingRecords(database, lastNight);
		expect(await rows('billing_trial_claims')).toEqual([]);
	});

	test('name who paid for 7 years after the year, and nothing else', async () => {
		await withdraw('sub_withdrawn', gone, alice);
		await audit('transfer:sub_moved:user_alice', 'billing_owner_transferred', gone, {
			newSubscriberUserId: alice
		});
		await audit('trial:claim:started', 'trial_started', gone);
		await audit('payer-cleanup:sub_moved:user_alice:then', 'billing_payer_cleanup_pending', gone);
		await audit(
			'payer-cleanup-completed:sub_moved:user_alice:then',
			'billing_payer_cleanup_completed',
			gone
		);
		await repository.upsertDeletionRequest({
			householdId: gone,
			requesterUserId: alice,
			state: 'purged',
			stripeCancellationId: 'sub_withdrawn',
			refundedAmountMinor: 500,
			currency: 'eur',
			requestedAt: paidAt
		});
		await repository.beginStripeEvent({ id: 'evt', type: 'invoice.paid', receivedAt: paidAt });

		await cleanBillingRecords(database, lastNight);

		const naming = (await rows('billing_audit_events')).filter((row) =>
			JSON.stringify(row).includes(alice)
		);
		expect(naming.map(({ event_type }) => event_type)).toEqual([
			'withdrawal_submitted',
			'billing_owner_transferred'
		]);
		expect(await rows('household_deletion_requests')).toMatchObject([
			{ requester_user_id: alice, refunded_amount_minor: 500 }
		]);

		await cleanBillingRecords(database, nightAfter);

		expect(await rows('billing_audit_events')).toEqual([]);
		expect(await rows('stripe_events')).toEqual([]);
		// An avoided food can still name this household, so that it was deleted stays.
		expect(await rows('household_deletion_requests')).toMatchObject([
			{
				household_id: gone,
				state: 'purged',
				requester_user_id: '',
				stripe_cancellation_id: null,
				refunded_amount_minor: null
			}
		]);
	});

	test('of a household deletion that never finished lose who asked, and can still be retried', async () => {
		await repository.upsertDeletionRequest({
			householdId: home,
			requesterUserId: alice,
			state: 'failed',
			stripeCancellationId: 'sub_open',
			requestedAt: paidAt
		});

		await cleanBillingRecords(database, lastNight);
		expect(await repository.deletionRequest(home)).toMatchObject({ requesterUserId: alice });
		await cleanBillingRecords(database, nightAfter);

		expect(await repository.deletionRequest(home)).toMatchObject({
			requesterUserId: '',
			state: 'failed',
			stripeCancellationId: 'sub_open'
		});
	});

	test('never ask for a refund again, wherever the cleanup stops', async () => {
		for (const id of ['sub_1', 'sub_2', 'sub_3']) await withdraw(id, gone, alice);
		// The same D1, which stops working after a number of deletes.
		let left = 0;
		const failing = {
			prepare: (sql: string) => {
				if (
					sql.startsWith('DELETE FROM billing_audit_events WHERE') &&
					sql.includes('occurred_at')
				) {
					if (left === 0) throw new Error('interrupted');
					left -= 1;
				}
				return database.prepare(sql);
			}
		} as unknown as D1Database;
		const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

		for (let night = 0; night < 8; night += 1) {
			left = 1;
			await cleanBillingRecords(failing, nightAfter, 1);
			expect(await repository.pendingWithdrawals()).toEqual([]);
		}
		error.mockRestore();
		expect(await rows('billing_audit_events')).toEqual([]);
	});

	test('keep counting two refunds for whoever still has an account', async () => {
		// Bob got his money back in a household that is gone. Alice did at home, and handed it over once.
		await withdraw('sub_1', gone, bob);
		await withdraw('sub_2', gone, bob);
		await withdraw('sub_3', home, alice);
		await withdraw('sub_4', home, alice);
		await audit('transfer:sub_4:user_carol', 'billing_owner_transferred', home, {
			newSubscriberUserId: 'user_carol'
		});

		await cleanBillingRecords(database, nightAfter);

		expect(await repository.refusesNewPlan({ workosUserId: bob })).toBe(true);
		expect(await repository.refusesNewPlan({ workosUserId: 'user_new', householdId: home })).toBe(
			true
		);
		// Nothing is waiting to be paid back again.
		expect(await repository.pendingWithdrawals()).toEqual([]);
		expect(JSON.stringify(await rows('billing_audit_events'))).not.toMatch(/user_alice|user_carol/);
	});
});
