CREATE TABLE `referral_links` (
	`workos_user_id` text PRIMARY KEY NOT NULL,
	`code` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`workos_user_id`) REFERENCES `users`(`workos_user_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `referral_links_code_unique` ON `referral_links` (`code`);--> statement-breakpoint
CREATE TABLE `referrals` (
	`id` text PRIMARY KEY NOT NULL,
	`inviter_user_id` text,
	`invited_user_id` text,
	`household_invite_id` text,
	`household_code` text,
	`address_key` text,
	`workos_invitation_id` text,
	`sends` integer DEFAULT 1 NOT NULL,
	`expires_at` text NOT NULL,
	`joined_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`inviter_user_id`) REFERENCES `users`(`workos_user_id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`invited_user_id`) REFERENCES `users`(`workos_user_id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `referrals_address_key_unique` ON `referrals` (`address_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `referrals_workos_invitation_unique` ON `referrals` (`workos_invitation_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `referrals_invited_user_unique` ON `referrals` (`invited_user_id`);--> statement-breakpoint
CREATE INDEX `referrals_inviter_idx` ON `referrals` (`inviter_user_id`);--> statement-breakpoint
CREATE INDEX `referrals_household_invite_idx` ON `referrals` (`household_invite_id`);