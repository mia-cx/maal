-- Preferences keep the foods, units and names they mention without a foreign key, which SQLite can only
-- drop by building the table again. Nothing refers to these five tables, so dropping the old ones
-- takes no other row along.
CREATE TABLE `__new_household_food_display_overrides` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`food_id` text NOT NULL,
	`locale` text NOT NULL,
	`preferred_food_alias_id` text,
	`preferred_measure_unit_id` text,
	`preferred_measure_base_unit_id` text,
	`schema_version` integer DEFAULT 1 NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`deleted_at` text,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`household_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "household_food_display_preferences_measure_pair_check" CHECK((("__new_household_food_display_overrides"."preferred_measure_unit_id" IS NULL AND "__new_household_food_display_overrides"."preferred_measure_base_unit_id" IS NULL) OR ("__new_household_food_display_overrides"."preferred_measure_unit_id" IS NOT NULL AND "__new_household_food_display_overrides"."preferred_measure_base_unit_id" IS NOT NULL)))
);
--> statement-breakpoint
INSERT INTO `__new_household_food_display_overrides`("id", "household_id", "food_id", "locale", "preferred_food_alias_id", "preferred_measure_unit_id", "preferred_measure_base_unit_id", "schema_version", "revision", "created_at", "updated_at", "deleted_at") SELECT "id", "household_id", "food_id", "locale", "preferred_food_alias_id", "preferred_measure_unit_id", "preferred_measure_base_unit_id", "schema_version", "revision", "created_at", "updated_at", "deleted_at" FROM `household_food_display_overrides`;--> statement-breakpoint
DROP TABLE `household_food_display_overrides`;--> statement-breakpoint
ALTER TABLE `__new_household_food_display_overrides` RENAME TO `household_food_display_overrides`;--> statement-breakpoint
CREATE UNIQUE INDEX `household_food_display_preferences_unique` ON `household_food_display_overrides` (`household_id`,`food_id`,`locale`);--> statement-breakpoint
CREATE TABLE `__new_household_unit_display_overrides` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`base_unit_id` text NOT NULL,
	`locale` text NOT NULL,
	`preferred_unit_id` text NOT NULL,
	`preferred_unit_alias_id` text,
	`schema_version` integer DEFAULT 1 NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`deleted_at` text,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`household_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_household_unit_display_overrides`("id", "household_id", "base_unit_id", "locale", "preferred_unit_id", "preferred_unit_alias_id", "schema_version", "revision", "created_at", "updated_at", "deleted_at") SELECT "id", "household_id", "base_unit_id", "locale", "preferred_unit_id", "preferred_unit_alias_id", "schema_version", "revision", "created_at", "updated_at", "deleted_at" FROM `household_unit_display_overrides`;--> statement-breakpoint
DROP TABLE `household_unit_display_overrides`;--> statement-breakpoint
ALTER TABLE `__new_household_unit_display_overrides` RENAME TO `household_unit_display_overrides`;--> statement-breakpoint
CREATE UNIQUE INDEX `household_unit_display_preferences_unique` ON `household_unit_display_overrides` (`household_id`,`locale`,`preferred_unit_id`);--> statement-breakpoint
CREATE TABLE `__new_user_food_display_overrides` (
	`id` text PRIMARY KEY NOT NULL,
	`workos_user_id` text NOT NULL,
	`food_id` text NOT NULL,
	`locale` text NOT NULL,
	`preferred_food_alias_id` text,
	`preferred_measure_unit_id` text,
	`preferred_measure_base_unit_id` text,
	`schema_version` integer DEFAULT 1 NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`deleted_at` text,
	FOREIGN KEY (`workos_user_id`) REFERENCES `users`(`workos_user_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "user_food_display_preferences_measure_pair_check" CHECK((("__new_user_food_display_overrides"."preferred_measure_unit_id" IS NULL AND "__new_user_food_display_overrides"."preferred_measure_base_unit_id" IS NULL) OR ("__new_user_food_display_overrides"."preferred_measure_unit_id" IS NOT NULL AND "__new_user_food_display_overrides"."preferred_measure_base_unit_id" IS NOT NULL)))
);
--> statement-breakpoint
INSERT INTO `__new_user_food_display_overrides`("id", "workos_user_id", "food_id", "locale", "preferred_food_alias_id", "preferred_measure_unit_id", "preferred_measure_base_unit_id", "schema_version", "revision", "created_at", "updated_at", "deleted_at") SELECT "id", "workos_user_id", "food_id", "locale", "preferred_food_alias_id", "preferred_measure_unit_id", "preferred_measure_base_unit_id", "schema_version", "revision", "created_at", "updated_at", "deleted_at" FROM `user_food_display_overrides`;--> statement-breakpoint
DROP TABLE `user_food_display_overrides`;--> statement-breakpoint
ALTER TABLE `__new_user_food_display_overrides` RENAME TO `user_food_display_overrides`;--> statement-breakpoint
CREATE UNIQUE INDEX `user_food_display_preferences_unique` ON `user_food_display_overrides` (`workos_user_id`,`food_id`,`locale`);--> statement-breakpoint
CREATE TABLE `__new_user_food_preferences` (
	`id` text PRIMARY KEY NOT NULL,
	`workos_user_id` text NOT NULL,
	`food_id` text NOT NULL,
	`food_name` text,
	`preference` text NOT NULL,
	`reason` text,
	`schema_version` integer DEFAULT 1 NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`deleted_at` text,
	FOREIGN KEY (`workos_user_id`) REFERENCES `users`(`workos_user_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "user_food_preferences_preference_check" CHECK("__new_user_food_preferences"."preference" IN ('favourite', 'like', 'dislike', 'disallowed'))
);
--> statement-breakpoint
INSERT INTO `__new_user_food_preferences`("id", "workos_user_id", "food_id", "food_name", "preference", "reason", "schema_version", "revision", "created_at", "updated_at", "deleted_at") SELECT "id", "workos_user_id", "food_id", "food_name", "preference", "reason", "schema_version", "revision", "created_at", "updated_at", "deleted_at" FROM `user_food_preferences`;--> statement-breakpoint
DROP TABLE `user_food_preferences`;--> statement-breakpoint
ALTER TABLE `__new_user_food_preferences` RENAME TO `user_food_preferences`;--> statement-breakpoint
CREATE UNIQUE INDEX `user_food_preferences_user_food_unique` ON `user_food_preferences` (`workos_user_id`,`food_id`);--> statement-breakpoint
CREATE TABLE `__new_user_unit_display_overrides` (
	`id` text PRIMARY KEY NOT NULL,
	`workos_user_id` text NOT NULL,
	`base_unit_id` text NOT NULL,
	`locale` text NOT NULL,
	`preferred_unit_id` text NOT NULL,
	`preferred_unit_alias_id` text,
	`schema_version` integer DEFAULT 1 NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`deleted_at` text,
	FOREIGN KEY (`workos_user_id`) REFERENCES `users`(`workos_user_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_user_unit_display_overrides`("id", "workos_user_id", "base_unit_id", "locale", "preferred_unit_id", "preferred_unit_alias_id", "schema_version", "revision", "created_at", "updated_at", "deleted_at") SELECT "id", "workos_user_id", "base_unit_id", "locale", "preferred_unit_id", "preferred_unit_alias_id", "schema_version", "revision", "created_at", "updated_at", "deleted_at" FROM `user_unit_display_overrides`;--> statement-breakpoint
DROP TABLE `user_unit_display_overrides`;--> statement-breakpoint
ALTER TABLE `__new_user_unit_display_overrides` RENAME TO `user_unit_display_overrides`;--> statement-breakpoint
CREATE UNIQUE INDEX `user_unit_display_preferences_unique` ON `user_unit_display_overrides` (`workos_user_id`,`locale`,`preferred_unit_id`);