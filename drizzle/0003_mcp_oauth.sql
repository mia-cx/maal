CREATE TABLE `mcp_oauth_answers` (
	`request_id` text PRIMARY KEY NOT NULL,
	`connection_id` text,
	`answered_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `mcp_oauth_clients` (
	`id` text PRIMARY KEY NOT NULL,
	`secret_hash` text,
	`name` text NOT NULL,
	`redirect_uris` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`last_used_at` text,
	CONSTRAINT "mcp_oauth_clients_redirect_uris_json_check" CHECK(json_valid("mcp_oauth_clients"."redirect_uris"))
);
--> statement-breakpoint
CREATE TABLE `mcp_oauth_tokens` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`connection_id` text NOT NULL,
	`kind` text NOT NULL,
	`resource` text NOT NULL,
	`redirect_uri` text,
	`code_challenge` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`expires_at` text NOT NULL,
	`used_at` text,
	FOREIGN KEY (`connection_id`) REFERENCES `mcp_keys`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "mcp_oauth_tokens_kind_check" CHECK("mcp_oauth_tokens"."kind" IN ('code', 'access', 'refresh'))
);
--> statement-breakpoint
CREATE INDEX `mcp_oauth_tokens_connection_idx` ON `mcp_oauth_tokens` (`connection_id`);--> statement-breakpoint
CREATE INDEX `mcp_oauth_tokens_expiry_idx` ON `mcp_oauth_tokens` (`expires_at`);--> statement-breakpoint
ALTER TABLE `mcp_keys` ADD `oauth_client_id` text;--> statement-breakpoint
CREATE INDEX `mcp_keys_oauth_client_idx` ON `mcp_keys` (`oauth_client_id`);