ALTER TABLE `mcp_oauth_clients` ADD `owner_user_id` text REFERENCES users(workos_user_id) ON DELETE cascade;--> statement-breakpoint
CREATE INDEX `mcp_oauth_clients_owner_idx` ON `mcp_oauth_clients` (`owner_user_id`);
