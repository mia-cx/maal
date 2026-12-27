import { Server, type Tool } from '@modelcontextprotocol/server';
import { JSONSchema } from 'effect';

import type { McpContext } from './context.js';
import { asToolError, toolError, toolResult } from './results.js';
import { decodeToolInput } from './schemas.js';
import type { ToolDefinition } from './tools.js';

export const schemaForToolList = (schema: ToolDefinition['inputSchema']): Tool['inputSchema'] => {
	const jsonSchema = JSONSchema.make(schema) as unknown as Record<string, unknown>;
	return (
		jsonSchema.type ? jsonSchema : { type: 'object', properties: {}, additionalProperties: false }
	) as Tool['inputSchema'];
};

export const registerToolHandlers = (
	server: Server,
	context: McpContext,
	definitions: readonly ToolDefinition[]
): void => {
	const byName = new Map<string, ToolDefinition>();
	for (const definition of definitions) {
		if (byName.has(definition.name)) {
			throw new TypeError(`Duplicate MCP tool name: ${definition.name}`);
		}
		byName.set(definition.name, definition);
	}
	server.setRequestHandler('tools/list', async () => ({
		tools: definitions.map((definition) => ({
			name: definition.name,
			description: definition.description,
			inputSchema: schemaForToolList(definition.inputSchema),
			annotations: definition.annotations
		}))
	}));
	server.setRequestHandler('tools/call', async (request) => {
		const definition = byName.get(request.params.name);
		if (!definition) return toolResult(toolError('unknown_tool', 'Unknown tool.'), true);
		try {
			const args = decodeToolInput(definition.inputSchema, request.params.arguments ?? {});
			return server.projectCallToolResult(
				toolResult(await definition.handler(context, args)),
				undefined
			);
		} catch (cause) {
			return server.projectCallToolResult(toolResult(asToolError(cause), true), undefined);
		}
	});
};
