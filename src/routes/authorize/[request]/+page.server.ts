import { error, fail, redirect, type RequestEvent } from '@sveltejs/kit';

import * as m from '$lib/paraglide/messages';
import {
	approveConnect,
	CONNECT_ACCESS,
	connectChoices,
	denyConnect,
	offeredAccess,
	openConnect,
	restartConnectHref
} from '$lib/server/mcp/oauth/consent.js';
import { describeRedirect } from '$lib/server/mcp/oauth/redirects.js';

import { connectEnvironment } from '../environment.server.js';
import type { Actions, PageServerLoad } from './$types';

const openPage = async (event: RequestEvent<{ request: string }>) => {
	const { env, adapter, secret } = connectEnvironment(event);
	const connect = await openConnect(event.cookies, event.params.request, secret);
	if (!connect) error(400, m.connect_expired());
	return { env, adapter, connect };
};

const loadChoices = async (input: Parameters<typeof connectChoices>[0]) => {
	try {
		return await connectChoices(input);
	} catch {
		error(503, m.connect_unavailable());
	}
};

/** Sends the person back with their answer. Each request gets one, so a second submit stops here. */
const returnToClient = (location: string | null): never => {
	if (!location) error(409, m.connect_already_answered_help());
	redirect(303, location, { external: true });
};

export const load: PageServerLoad = async (event) => {
	const { env, adapter, connect } = await openPage(event);
	const { request, identity } = connect;
	const choices = await loadChoices({ database: env.DB, adapter, userId: identity.userId });
	return {
		clientName: request.clientName,
		publisher: request.publisher,
		destination: describeRedirect(request.redirectUri),
		email: identity.email,
		switchAccountHref: restartConnectHref(request),
		access: offeredAccess(request),
		blocked: choices.kind === 'households' ? null : choices.kind,
		households:
			choices.kind === 'households'
				? choices.households
						.map(({ householdId, householdName }) => ({ id: householdId, name: householdName }))
						.sort((left, right) => left.name.localeCompare(right.name))
				: []
	};
};

export const actions: Actions = {
	cancel: async (event) => {
		const { env, connect } = await openPage(event);
		returnToClient(
			await denyConnect({
				cookies: event.cookies,
				database: env.DB,
				request: connect.request,
				origin: event.url.origin
			})
		);
	},
	connect: async (event) => {
		const { env, adapter, connect } = await openPage(event);
		const form = await event.request.formData();
		const offered = offeredAccess(connect.request);
		const access = CONNECT_ACCESS.find((level) => level === form.get('access'));
		// The form is only a wish: what this person may share is worked out again here.
		const choices = await loadChoices({
			database: env.DB,
			adapter,
			userId: connect.identity.userId
		});
		if (choices.kind !== 'households') redirect(303, event.url.pathname);
		const asked = new Set(form.getAll('household'));
		const householdIds = choices.households
			.map(({ householdId }) => householdId)
			.filter((householdId) => asked.has(householdId));
		if (!access || !offered.includes(access) || householdIds.length !== asked.size) {
			return fail(400, { problem: m.connect_choice_changed(), access: null, householdIds: [] });
		}
		if (householdIds.length === 0) {
			return fail(400, {
				problem: m.settings_choose_at_least_one_household(),
				access,
				householdIds
			});
		}
		returnToClient(
			await approveConnect({
				cookies: event.cookies,
				database: env.DB,
				connect,
				householdIds,
				access,
				origin: event.url.origin
			})
		);
	}
};
