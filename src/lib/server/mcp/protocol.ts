import { Server } from '@modelcontextprotocol/server';
import { createMcpHandler } from 'agents/mcp/server';

import { D1RemoteDomainPort, type RemoteDomainPort } from '$lib/server/domain/remote-port.js';
import type { HouseholdIdentityAdapter } from '$lib/server/household-administration/identity.js';
import { fetchRecipeCandidate } from '$lib/server/recipe-import/parser.js';
import type { RemoteComputeLimiter } from '$lib/server/recipe-import/remote-compute.js';

import {
	authorizeMcpRequest,
	mcpAuthorizationResponse,
	type LiveMembershipProvider
} from './authorization.js';
import { isRecord } from './builders.js';
import type { McpPrincipal } from './contracts.js';
import {
	createMcpHouseholdAdministrationPort,
	type McpHouseholdAdministrationPort
} from './administration.js';
import { registerToolHandlers } from './registry.js';
import { tools } from './tools.js';

export const MCP_ALLOWED_HOSTNAMES = [
	'maal.is',
	'maal.mia.cx',
	'staging.maal.is',
	'maal.test',
	'localhost',
	'127.0.0.1'
];

export const createMaalMcpServer = (
	context: Parameters<typeof registerToolHandlers>[1]
): Server => {
	const server = new Server({ name: 'maal', version: '1.0.0' }, { capabilities: { tools: {} } });
	registerToolHandlers(server, context, tools);
	return server;
};

export const createMaalMcpHandler = (input: {
	principal: McpPrincipal;
	domain: RemoteDomainPort;
	limiter: RemoteComputeLimiter;
	administration: McpHouseholdAdministrationPort;
	fetchCandidate?: typeof fetchRecipeCandidate;
	onServerCreated?: (server: Server, era: 'modern' | 'legacy') => void;
}) =>
	createMcpHandler(
		({ era }) => {
			const server = createMaalMcpServer({
				principal: input.principal,
				domain: input.domain,
				limiter: input.limiter,
				fetchRecipeCandidate: input.fetchCandidate ?? fetchRecipeCandidate,
				administration: input.administration
			});
			input.onServerCreated?.(server, era);
			return server;
		},
		{
			route: '/mcp',
			legacy: 'stateless',
			responseMode: 'json',
			corsOptions: false,
			allowedHostnames: MCP_ALLOWED_HOSTNAMES,
			allowedOriginHostnames: [
				'maal.is',
				'maal.mia.cx',
				'staging.maal.is',
				'maal.test',
				'localhost'
			]
		}
	);

const writingTools = new Set(
	tools.filter(({ annotations }) => annotations?.readOnlyHint !== true).map(({ name }) => name)
);

/** Whether a request calls a tool that changes something. One that can't be read changes nothing. */
const callsWritingTool = async (request: Request): Promise<boolean> => {
	const body: unknown = await request
		.clone()
		.json()
		.catch(() => null);
	return [body].flat().some((message) => {
		if (!isRecord(message) || message.method !== 'tools/call' || !isRecord(message.params)) {
			return false;
		}
		return typeof message.params.name === 'string' && writingTools.has(message.params.name);
	});
};

export const handleMcpPost = async (input: {
	request: Request;
	environment: Env;
	membershipProvider?: LiveMembershipProvider;
	domain?: RemoteDomainPort;
	limiter?: RemoteComputeLimiter;
	administration?: McpHouseholdAdministrationPort;
	identity?: HouseholdIdentityAdapter;
	fetchCandidate?: typeof fetchRecipeCandidate;
	onServerCreated?: (server: Server, era: 'modern' | 'legacy') => void;
}): Promise<Response> => {
	let principal;
	try {
		principal = await authorizeMcpRequest({
			request: input.request,
			environment: input.environment,
			shares: () => callsWritingTool(input.request),
			...(input.membershipProvider ? { membershipProvider: input.membershipProvider } : {})
		});
	} catch (cause) {
		return mcpAuthorizationResponse(cause, new URL(input.request.url).origin);
	}
	const limiter = input.limiter ?? input.environment.RECIPE_URL_RATE_LIMIT;
	if (!limiter) {
		return Response.json(
			{ error: 'remote_compute_unavailable' },
			{ status: 503, headers: { 'cache-control': 'no-store' } }
		);
	}
	const handler = createMaalMcpHandler({
		principal,
		domain: input.domain ?? new D1RemoteDomainPort(input.environment.DB, principal.keyId),
		limiter,
		administration:
			input.administration ??
			createMcpHouseholdAdministrationPort(principal, input.environment, input.identity),
		...(input.fetchCandidate ? { fetchCandidate: input.fetchCandidate } : {}),
		...(input.onServerCreated ? { onServerCreated: input.onServerCreated } : {})
	});
	return handler.fetch(input.request);
};
