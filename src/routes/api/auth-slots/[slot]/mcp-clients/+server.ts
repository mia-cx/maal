import { Schema } from 'effect';
import type { RequestHandler } from './$types';

import { assertMcpKeyManagementCapability, McpKeyRequestError } from '$lib/server/mcp/index.js';
import { OAuthClientRepository, RedirectUrisSchema } from '$lib/server/mcp/oauth/clients.js';
import {
	noStore,
	readSettingsRequest,
	settingsErrorResponse
} from '$lib/server/mcp/settings-requests.js';
import { authenticateSyncSlot } from '$lib/server/sync/auth.js';

const CreateClientSchema = Schema.Struct({
	name: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(80)),
	redirectUris: RedirectUrisSchema
});

const ClientIdSchema = Schema.Struct({ clientId: Schema.String.pipe(Schema.minLength(1)) });

export const GET: RequestHandler = async (event) => {
	try {
		const environment = event.platform?.env;
		if (!environment?.DB) throw new Error('database_unavailable');
		const actor = await authenticateSyncSlot(event);
		return Response.json(
			{ clients: await new OAuthClientRepository(environment.DB).listOwned(actor.workosUserId) },
			{ headers: noStore }
		);
	} catch (cause) {
		return settingsErrorResponse(cause);
	}
};

export const POST: RequestHandler = async (event) => {
	try {
		const environment = event.platform?.env;
		if (!environment?.DB) throw new Error('database_unavailable');
		const [actor, body] = await Promise.all([
			authenticateSyncSlot(event),
			readSettingsRequest(event.request, CreateClientSchema)
		]);
		const now = new Date().toISOString();
		await assertMcpKeyManagementCapability({
			database: environment.DB,
			ownerUserId: actor.workosUserId,
			liveMemberships: actor.activeMemberships,
			now
		});
		const created = await new OAuthClientRepository(environment.DB).createOwned({
			ownerUserId: actor.workosUserId,
			name: body.name,
			redirectUris: body.redirectUris,
			now
		});
		return Response.json(created, { status: 201, headers: noStore });
	} catch (cause) {
		return settingsErrorResponse(cause);
	}
};

export const DELETE: RequestHandler = async (event) => {
	try {
		const environment = event.platform?.env;
		if (!environment?.DB) throw new Error('database_unavailable');
		const [actor, body] = await Promise.all([
			authenticateSyncSlot(event),
			readSettingsRequest(event.request, ClientIdSchema)
		]);
		const deleted = await new OAuthClientRepository(environment.DB).deleteOwned(
			actor.workosUserId,
			body.clientId,
			new Date().toISOString()
		);
		if (!deleted) throw new McpKeyRequestError('not_found');
		return Response.json({ deleted: true }, { headers: noStore });
	} catch (cause) {
		return settingsErrorResponse(cause);
	}
};
