import { createServer } from 'node:http';

import {
	Client,
	StreamableHTTPClientTransport,
	UnauthorizedError
} from '@modelcontextprotocol/client';

import { enterAuthenticatorCode } from './proof-authenticator.ts';
import { assert } from './staging-cutover-proof.mjs';
import { proofClientName } from './staging-fixture-rows.mjs';

/** Claude Code describes itself here, and it returns to a random port on the person's computer. */
const CLAUDE_CODE = 'https://claude.ai/oauth/claude-code-client-metadata';
/** Claude on the web, on the desktop, and on a phone. */
const CLAUDE = {
	clientId: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
	redirectUri: 'https://claude.ai/api/mcp/auth_callback'
};
const CONSENT_PATH = /^\/authorize\/([0-9a-f]{32})$/;
const AN_EXPIRED_TOKEN = `mat_${'x'.repeat(43)}`;

/** One assistant, on the official client: it remembers what Maal gave it and hands over sign-in. */
const createAssistant = ({ baseUrl, listener, identity, versionNegotiation }) => {
	const { redirectUri } = listener;
	const memory = {};
	const authProvider = {
		redirectUrl: redirectUri,
		...(identity.metadataUrl ? { clientMetadataUrl: identity.metadataUrl } : {}),
		clientMetadata: {
			client_name: identity.name,
			redirect_uris: [redirectUri],
			token_endpoint_auth_method: 'none',
			grant_types: ['authorization_code', 'refresh_token'],
			response_types: ['code']
		},
		state: () => 'staging-proof',
		clientInformation: () => memory.client,
		saveClientInformation: (client) => void (memory.client = client),
		tokens: () => memory.tokens,
		saveTokens: (tokens) => void (memory.tokens = tokens),
		redirectToAuthorization: (url) => void (memory.signInUrl = url),
		saveCodeVerifier: (verifier) => void (memory.verifier = verifier),
		codeVerifier: () => memory.verifier,
		// Lets the client check that the server that answers is the one it asked.
		saveDiscoveryState: (discovery) => void (memory.discovery = discovery),
		discoveryState: () => memory.discovery
	};
	const transport = () =>
		new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), { authProvider });
	const client = () =>
		new Client(
			{ name: 'maal-staging-proof', version: '1.0.0' },
			versionNegotiation ? { versionNegotiation } : undefined
		);
	return {
		memory,
		/** Starts with only the address, as a person would, and trades their answer for tokens. */
		async connect(answer) {
			const first = transport();
			const refusal = await new Client({ name: 'maal-staging-proof', version: '1.0.0' })
				.connect(first)
				.catch((cause) => cause);
			assert(refusal instanceof UnauthorizedError, 'MCP did not ask the assistant to sign in.');
			assert(memory.signInUrl, 'The assistant did not find where to sign in.');
			await answer(memory.signInUrl);
			const back = await listener.arrived;
			assert(back.searchParams.get('state') === 'staging-proof', 'Maal changed the state.');
			await first.finishAuth(back.searchParams);
			assert(memory.tokens?.refresh_token, 'The assistant got no refresh token.');
		},
		async use(action) {
			const connected = client();
			try {
				await connected.connect(transport());
				return await action(connected);
			} finally {
				await connected.close().catch(() => undefined);
			}
		}
	};
};

const signInOnAuthKit = async (page, { email, password, authenticator }) => {
	const authenticatorCode = await authenticator.code();
	const emailInput = page.locator('input[type="email"], input[name="email"]').first();
	if (await emailInput.isVisible()) {
		await emailInput.fill(email);
		await page.locator('button[type="submit"]').click();
	}
	const passwordInput = page.locator('input[type="password"]').first();
	await passwordInput.waitFor({ state: 'visible' });
	await passwordInput.fill(password);
	await page.getByRole('button', { name: /^sign in$/i }).click();
	await enterAuthenticatorCode(page, authenticatorCode);
};

/** Waits on this computer for the browser to come back, as a command-line assistant does. */
const listenForReturn = async (host) => {
	let arrive;
	const arrived = new Promise((resolve) => (arrive = resolve));
	const server = createServer((request, response) => {
		const url = new URL(request.url, `http://${host}`);
		response.end('Back at the assistant.');
		if (url.pathname === '/callback') arrive(url);
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	return {
		redirectUri: `http://${host}:${server.address().port}/callback`,
		arrived,
		close: () => {
			server.close();
			server.closeAllConnections();
		}
	};
};

/** Signs in and answers the consent page in a fresh browser. */
const answerInBrowser = async ({ browser, person, signInUrl, access, onConnectRequest }) => {
	const context = await browser.newContext({ locale: 'en-US' });
	try {
		const page = await context.newPage();
		await page.goto(signInUrl.href);
		await signInOnAuthKit(page, person);
		await page.waitForURL((url) => CONSENT_PATH.test(url.pathname));
		await onConnectRequest(CONSENT_PATH.exec(new URL(page.url()).pathname)[1]);

		const readOnly = page.locator('input[name="access"][value="read"]');
		assert(await readOnly.isChecked(), 'The consent page did not start with read-only.');
		const households = page.locator('input[name="household"]');
		assert(
			(await households.count()) === 1 && (await households.isChecked()),
			'The consent page did not choose the only household.'
		);
		if (access === 'full') await page.locator('input[name="access"][value="full"]').check();
		await page.getByRole('button', { name: 'Connect', exact: true }).click();
		await page.waitForURL((url) => url.pathname === '/callback');
	} finally {
		await context.close();
	}
};

/** What an assistant sees once the person or the assistant itself ended the connection. */
const assertDisconnected = async (baseUrl, clientId, tokens, name) => {
	const call = await fetch(`${baseUrl}/mcp`, {
		method: 'POST',
		headers: {
			authorization: `Bearer ${tokens.access_token}`,
			'content-type': 'application/json',
			accept: 'application/json, text/event-stream'
		},
		body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
	});
	assert(call.status === 401, `${name} still worked after it was disconnected (${call.status}).`);
	const renewal = await postForm(`${baseUrl}/token`, {
		grant_type: 'refresh_token',
		refresh_token: tokens.refresh_token,
		client_id: clientId
	});
	assert(
		renewal.status === 400 && (await renewal.json()).error === 'invalid_grant',
		`${name} could renew its access after it was disconnected.`
	);
};

const postForm = (url, fields) =>
	fetch(url, {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams(fields).toString()
	});

/**
 * Connects two assistants that sign in, with only the MCP address: one that registers itself, which
 * ChatGPT can do, and one that points at Claude Code's own description. The first may only read and
 * disconnects itself. The second may do everything, renews its access, and is disconnected by the
 * person in Settings.
 *
 * `onConnectRequest` gets the ID of each consent request before it is answered, for clean-up.
 */
export const proveAssistants = async (input) => {
	const listeners = await Promise.all([listenForReturn('127.0.0.1'), listenForReturn('localhost')]);
	try {
		return await connectAndUseAssistants(input, listeners);
	} finally {
		for (const listener of listeners) listener.close();
	}
};

const connectAndUseAssistants = async (input, [registeredReturn, describedReturn]) => {
	const { baseUrl, browser, person, nonce, householdId, mealTitle, date } = input;
	const { onConnectRequest, listConnections, disconnect } = input;
	const checks = {};
	const answer = (access) => (signInUrl) =>
		answerInBrowser({ browser, person, signInUrl, access, onConnectRequest });
	const writeMeal = (client) =>
		client.callTool({
			name: 'create_household_meal',
			arguments: {
				householdId,
				customMeal: { title: mealTitle, ingredients: ['water'], instructions: ['Simmer.'] },
				date
			}
		});
	const readsHousehold = async (client) => {
		const read = await client.callTool({ name: 'list_user_households', arguments: {} });
		return !read.isError && JSON.stringify(read).includes(householdId);
	};

	const registered = createAssistant({
		baseUrl,
		listener: registeredReturn,
		identity: { name: proofClientName(nonce) }
	});
	await registered.connect(answer('read'));
	checks.assistantRegisteredAndSignedIn = true;
	await registered.use(async (client) => {
		assert(await readsHousehold(client), 'A read-only assistant could not read.');
		const refused = await writeMeal(client);
		assert(
			refused.isError && JSON.stringify(refused).includes('insufficient_scope'),
			'A read-only assistant was not refused a write.'
		);
	});
	checks.readOnlyAssistantReadsAndIsRefusedWrites = true;
	const registeredId = registered.memory.client.client_id;
	const revoked = await postForm(`${baseUrl}/revoke`, {
		token: registered.memory.tokens.refresh_token,
		client_id: registeredId
	});
	assert(revoked.ok, 'An assistant could not disconnect itself.');
	await assertDisconnected(baseUrl, registeredId, registered.memory.tokens, 'The first assistant');
	checks.assistantDisconnectedItself = true;

	const described = createAssistant({
		baseUrl,
		listener: describedReturn,
		identity: { name: 'Claude Code', metadataUrl: CLAUDE_CODE },
		versionNegotiation: { mode: 'auto' }
	});
	await described.connect(answer('full'));
	assert(
		described.memory.client.client_id === CLAUDE_CODE,
		'The assistant registered instead of using its own description.'
	);
	checks.assistantSignedInWithItsOwnDescription = true;
	const written = await described.use(async (client) => {
		assert(await readsHousehold(client), 'An assistant with full access could not read.');
		return writeMeal(client);
	});
	assert(!written.isError, 'An assistant with full access could not write.');
	checks.fullAccessAssistantReadsAndWrites = true;

	const before = described.memory.tokens;
	described.memory.tokens = { ...before, access_token: AN_EXPIRED_TOKEN };
	assert(await described.use(readsHousehold), 'An assistant could not renew its access.');
	const after = described.memory.tokens;
	assert(
		after.access_token !== AN_EXPIRED_TOKEN && after.refresh_token !== before.refresh_token,
		'Renewing did not replace both tokens.'
	);
	checks.assistantRenewedItsAccess = true;

	const connections = (await listConnections()).filter(
		({ signedIn, revokedAt }) => signedIn && revokedAt === null
	);
	assert(connections.length === 1, 'Settings did not list exactly the connected assistant.');
	await disconnect(connections[0].id);
	await assertDisconnected(baseUrl, CLAUDE_CODE, after, 'The second assistant');
	checks.personDisconnectedAssistant = true;

	// The Claude apps return to claude.ai, so the proof stops where the person would sign in.
	const claude = new URL(`${baseUrl}/authorize`);
	claude.search = new URLSearchParams({
		response_type: 'code',
		client_id: CLAUDE.clientId,
		redirect_uri: CLAUDE.redirectUri,
		code_challenge: 'c'.repeat(43),
		code_challenge_method: 'S256',
		resource: `${baseUrl}/mcp`
	}).toString();
	const toSignIn = await fetch(claude, { redirect: 'manual' });
	assert(
		toSignIn.status === 303 && new URL(toSignIn.headers.get('location')).origin !== baseUrl,
		'Maal did not accept the description of the Claude apps.'
	);
	checks.claudeAppsReachSignIn = true;
	return { checks };
};
