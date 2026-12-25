CREATE TABLE `maintenance_cursors` (
	`job` text PRIMARY KEY NOT NULL,
	`position` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `household_memberships` ADD `revision` integer DEFAULT 1 NOT NULL;