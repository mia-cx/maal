CREATE TABLE `account_deletion_requests` (
	`workos_user_id` text PRIMARY KEY NOT NULL,
	`state` text NOT NULL,
	`requested_at` text NOT NULL,
	`recoverable_until` text NOT NULL,
	CONSTRAINT "account_deletion_requests_state_check" CHECK("account_deletion_requests"."state" IN ('recoverable', 'purging'))
);
--> statement-breakpoint
CREATE INDEX `account_deletion_requests_recovery_idx` ON `account_deletion_requests` (`state`,`recoverable_until`);