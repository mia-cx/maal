import Dexie from 'dexie';
import { uuidv7 } from 'uuidv7';
import { afterEach, expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

import { openMaalDatabase, type MaalDatabase } from '$lib/client/local/database.js';
import McpOAuthClients from '$lib/components/settings/mcp-oauth-clients.svelte';
import '../../src/routes/layout.css';

let database: MaalDatabase;

afterEach(async () => {
	vi.unstubAllGlobals();
	database.close();
	await Dexie.delete(database.name);
});

const clientNamed = (name: string) => ({
	id: `mcpc_${name}`,
	name,
	redirectUris: ['https://claude.ai/api/mcp/auth_callback'],
	lastUsedAt: null
});

test('a client created before the list arrives stays in the list', async () => {
	database = await openMaalDatabase(`mcp-oauth-clients-${crypto.randomUUID()}`);
	const profileId = uuidv7();
	await database.profiles.put({
		profileId,
		workosUserId: 'user_alice',
		displayName: 'Alice',
		email: 'alice@example.test',
		profilePictureUrl: null,
		locale: 'en-NL',
		timezone: 'Europe/Amsterdam',
		pinSalt: null,
		pinVerifier: null,
		lockPolicy: 'none',
		lastUsedAt: '2026-12-27T12:00:00.000Z',
		authState: 'authenticated'
	});
	await database.authSlots.put({
		authSlotId: 'a'.repeat(32),
		profileId,
		workosUserId: 'user_alice',
		sessionState: 'authenticated',
		lastRefreshedAt: null,
		lastVerifiedAt: null,
		nextRetryAt: null,
		retryCount: 0
	});
	const list = Promise.withResolvers<Response>();
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>(async (_input, init) =>
			init?.method === 'POST'
				? Response.json({ secret: 'mcps_secret', client: clientNamed('Kitchen') }, { status: 201 })
				: list.promise
		)
	);
	const screen = await render(McpOAuthClients, {
		database,
		profileId,
		formOpen: false,
		onconnectionsended: () => {}
	});

	await screen.getByRole('button', { name: 'Create OAuth client' }).click();
	await screen.getByLabelText('Name').fill('Kitchen');
	await screen.getByRole('checkbox', { name: /Claude/ }).click();
	await screen.getByRole('button', { name: 'Create OAuth client' }).click();
	await screen.getByRole('button', { name: 'Done' }).click();
	// The server read this list before it stored the new client.
	list.resolve(Response.json({ clients: [clientNamed('Office')] }));

	await expect.element(screen.getByText('Office', { exact: true })).toBeVisible();
	await expect.element(screen.getByText('Kitchen', { exact: true })).toBeVisible();
});
