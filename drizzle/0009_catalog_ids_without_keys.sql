-- The parts of recipes and meals, and the preferences, keep the foods, units and names they mention
-- without a foreign key, which SQLite can only drop by building the table again. Nothing refers to
-- these eleven tables, so dropping the old ones takes no other row along.
CREATE TABLE `__new_meal_ingredients` (
	`id` text PRIMARY KEY NOT NULL,
	`meal_id` text NOT NULL,
	`line_index` integer NOT NULL,
	`original_text` text NOT NULL,
	`source_amount_text` text,
	`source_unit_label` text,
	`source_food_label` text NOT NULL,
	`food_id` text,
	`quantity` real,
	`quantity_max` real,
	`unit_id` text,
	`base_unit_id` text,
	`optional` integer DEFAULT false NOT NULL,
	`confidence` real DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`meal_id`) REFERENCES `meals`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "meal_ingredients_line_nonnegative" CHECK("__new_meal_ingredients"."line_index" >= 0),
	CONSTRAINT "meal_ingredients_unit_pair_check" CHECK((("__new_meal_ingredients"."unit_id" IS NULL AND "__new_meal_ingredients"."base_unit_id" IS NULL) OR ("__new_meal_ingredients"."unit_id" IS NOT NULL AND "__new_meal_ingredients"."base_unit_id" IS NOT NULL))),
	CONSTRAINT "meal_ingredients_range_check" CHECK("__new_meal_ingredients"."quantity_max" IS NULL OR ("__new_meal_ingredients"."quantity" IS NOT NULL AND "__new_meal_ingredients"."quantity_max" > "__new_meal_ingredients"."quantity")),
	CONSTRAINT "meal_ingredients_confidence_range" CHECK("__new_meal_ingredients"."confidence" IS NULL OR ("__new_meal_ingredients"."confidence" >= 0 AND "__new_meal_ingredients"."confidence" <= 1))
);
--> statement-breakpoint
INSERT INTO `__new_meal_ingredients`("id", "meal_id", "line_index", "original_text", "source_amount_text", "source_unit_label", "source_food_label", "food_id", "quantity", "quantity_max", "unit_id", "base_unit_id", "optional", "confidence", "created_at") SELECT "id", "meal_id", "line_index", "original_text", "source_amount_text", "source_unit_label", "source_food_label", "food_id", "quantity", "quantity_max", "unit_id", "base_unit_id", "optional", "confidence", "created_at" FROM `meal_ingredients`;--> statement-breakpoint
DROP TABLE `meal_ingredients`;--> statement-breakpoint
ALTER TABLE `__new_meal_ingredients` RENAME TO `meal_ingredients`;--> statement-breakpoint
CREATE UNIQUE INDEX `meal_ingredients_meal_line_unique` ON `meal_ingredients` (`meal_id`,`line_index`);--> statement-breakpoint
CREATE INDEX `meal_ingredients_food_idx` ON `meal_ingredients` (`food_id`);--> statement-breakpoint
CREATE TABLE `__new_meal_instruction_events` (
	`id` text PRIMARY KEY NOT NULL,
	`meal_instruction_id` text NOT NULL,
	`kind` text NOT NULL,
	`appliance` text,
	`source_text` text NOT NULL,
	`value` real,
	`unit_id` text,
	`base_value` real,
	`base_unit_id` text,
	`confidence` real DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`meal_instruction_id`) REFERENCES `meal_instructions`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "meal_instruction_events_kind_check" CHECK("__new_meal_instruction_events"."kind" IN ('temperature', 'duration', 'appliance', 'action')),
	CONSTRAINT "meal_instruction_events_appliance_check" CHECK("__new_meal_instruction_events"."appliance" IS NULL OR "__new_meal_instruction_events"."appliance" IN ('oven', 'stovetop', 'microwave', 'air_fryer', 'slow_cooker', 'rice_cooker', 'blender', 'food_processor', 'grill')),
	CONSTRAINT "meal_instruction_events_unit_pair_check" CHECK((("__new_meal_instruction_events"."unit_id" IS NULL AND "__new_meal_instruction_events"."base_unit_id" IS NULL) OR ("__new_meal_instruction_events"."unit_id" IS NOT NULL AND "__new_meal_instruction_events"."base_unit_id" IS NOT NULL))),
	CONSTRAINT "meal_instruction_events_payload_check" CHECK((
	("__new_meal_instruction_events"."kind" = 'appliance' AND "__new_meal_instruction_events"."appliance" IS NOT NULL AND "__new_meal_instruction_events"."value" IS NULL AND "__new_meal_instruction_events"."unit_id" IS NULL AND "__new_meal_instruction_events"."base_value" IS NULL AND "__new_meal_instruction_events"."base_unit_id" IS NULL)
	OR ("__new_meal_instruction_events"."kind" IN ('temperature', 'duration') AND "__new_meal_instruction_events"."appliance" IS NULL AND "__new_meal_instruction_events"."value" IS NOT NULL AND "__new_meal_instruction_events"."unit_id" IS NOT NULL AND "__new_meal_instruction_events"."base_value" IS NOT NULL AND "__new_meal_instruction_events"."base_unit_id" IS NOT NULL)
	OR ("__new_meal_instruction_events"."kind" = 'action' AND "__new_meal_instruction_events"."appliance" IS NULL AND "__new_meal_instruction_events"."value" IS NULL AND "__new_meal_instruction_events"."unit_id" IS NULL AND "__new_meal_instruction_events"."base_value" IS NULL AND "__new_meal_instruction_events"."base_unit_id" IS NULL)
)),
	CONSTRAINT "meal_instruction_events_confidence_range" CHECK("__new_meal_instruction_events"."confidence" IS NULL OR ("__new_meal_instruction_events"."confidence" >= 0 AND "__new_meal_instruction_events"."confidence" <= 1))
);
--> statement-breakpoint
INSERT INTO `__new_meal_instruction_events`("id", "meal_instruction_id", "kind", "appliance", "source_text", "value", "unit_id", "base_value", "base_unit_id", "confidence", "created_at") SELECT "id", "meal_instruction_id", "kind", "appliance", "source_text", "value", "unit_id", "base_value", "base_unit_id", "confidence", "created_at" FROM `meal_instruction_events`;--> statement-breakpoint
DROP TABLE `meal_instruction_events`;--> statement-breakpoint
ALTER TABLE `__new_meal_instruction_events` RENAME TO `meal_instruction_events`;--> statement-breakpoint
CREATE TABLE `__new_meal_nutrition_facts` (
	`id` text PRIMARY KEY NOT NULL,
	`meal_id` text NOT NULL,
	`nutrient` text NOT NULL,
	`schema_org_property` text NOT NULL,
	`original_text` text NOT NULL,
	`amount` real,
	`unit_id` text,
	`base_amount` real,
	`base_unit_id` text,
	`locale` text DEFAULT 'en-US' NOT NULL,
	`confidence` real DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`meal_id`) REFERENCES `meals`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "meal_nutrition_facts_nutrient_check" CHECK("__new_meal_nutrition_facts"."nutrient" IN ('calories', 'carbohydrate', 'cholesterol', 'fat', 'fiber', 'protein', 'saturated_fat', 'serving_size', 'sodium', 'sugar', 'trans_fat', 'unsaturated_fat', 'other')),
	CONSTRAINT "meal_nutrition_facts_unit_pair_check" CHECK((("__new_meal_nutrition_facts"."unit_id" IS NULL AND "__new_meal_nutrition_facts"."base_unit_id" IS NULL) OR ("__new_meal_nutrition_facts"."unit_id" IS NOT NULL AND "__new_meal_nutrition_facts"."base_unit_id" IS NOT NULL))),
	CONSTRAINT "meal_nutrition_facts_confidence_range" CHECK("__new_meal_nutrition_facts"."confidence" IS NULL OR ("__new_meal_nutrition_facts"."confidence" >= 0 AND "__new_meal_nutrition_facts"."confidence" <= 1))
);
--> statement-breakpoint
INSERT INTO `__new_meal_nutrition_facts`("id", "meal_id", "nutrient", "schema_org_property", "original_text", "amount", "unit_id", "base_amount", "base_unit_id", "locale", "confidence", "created_at", "updated_at") SELECT "id", "meal_id", "nutrient", "schema_org_property", "original_text", "amount", "unit_id", "base_amount", "base_unit_id", "locale", "confidence", "created_at", "updated_at" FROM `meal_nutrition_facts`;--> statement-breakpoint
DROP TABLE `meal_nutrition_facts`;--> statement-breakpoint
ALTER TABLE `__new_meal_nutrition_facts` RENAME TO `meal_nutrition_facts`;--> statement-breakpoint
CREATE UNIQUE INDEX `meal_nutrition_facts_unique` ON `meal_nutrition_facts` (`meal_id`,`schema_org_property`);--> statement-breakpoint
CREATE TABLE `__new_recipe_ingredients` (
	`id` text PRIMARY KEY NOT NULL,
	`recipe_id` text NOT NULL,
	`line_index` integer NOT NULL,
	`original_text` text NOT NULL,
	`source_amount_text` text,
	`source_unit_label` text,
	`source_food_label` text NOT NULL,
	`food_id` text,
	`quantity` real,
	`quantity_max` real,
	`unit_id` text,
	`base_unit_id` text,
	`optional` integer DEFAULT false NOT NULL,
	`confidence` real DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`recipe_id`) REFERENCES `recipes`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "recipe_ingredients_line_nonnegative" CHECK("__new_recipe_ingredients"."line_index" >= 0),
	CONSTRAINT "recipe_ingredients_unit_pair_check" CHECK((("__new_recipe_ingredients"."unit_id" IS NULL AND "__new_recipe_ingredients"."base_unit_id" IS NULL) OR ("__new_recipe_ingredients"."unit_id" IS NOT NULL AND "__new_recipe_ingredients"."base_unit_id" IS NOT NULL))),
	CONSTRAINT "recipe_ingredients_range_check" CHECK("__new_recipe_ingredients"."quantity_max" IS NULL OR ("__new_recipe_ingredients"."quantity" IS NOT NULL AND "__new_recipe_ingredients"."quantity_max" > "__new_recipe_ingredients"."quantity")),
	CONSTRAINT "recipe_ingredients_confidence_range" CHECK("__new_recipe_ingredients"."confidence" IS NULL OR ("__new_recipe_ingredients"."confidence" >= 0 AND "__new_recipe_ingredients"."confidence" <= 1))
);
--> statement-breakpoint
INSERT INTO `__new_recipe_ingredients`("id", "recipe_id", "line_index", "original_text", "source_amount_text", "source_unit_label", "source_food_label", "food_id", "quantity", "quantity_max", "unit_id", "base_unit_id", "optional", "confidence", "created_at") SELECT "id", "recipe_id", "line_index", "original_text", "source_amount_text", "source_unit_label", "source_food_label", "food_id", "quantity", "quantity_max", "unit_id", "base_unit_id", "optional", "confidence", "created_at" FROM `recipe_ingredients`;--> statement-breakpoint
DROP TABLE `recipe_ingredients`;--> statement-breakpoint
ALTER TABLE `__new_recipe_ingredients` RENAME TO `recipe_ingredients`;--> statement-breakpoint
CREATE UNIQUE INDEX `recipe_ingredients_recipe_line_unique` ON `recipe_ingredients` (`recipe_id`,`line_index`);--> statement-breakpoint
CREATE INDEX `recipe_ingredients_food_idx` ON `recipe_ingredients` (`food_id`);--> statement-breakpoint
CREATE TABLE `__new_recipe_instruction_events` (
	`id` text PRIMARY KEY NOT NULL,
	`recipe_instruction_id` text NOT NULL,
	`kind` text NOT NULL,
	`appliance` text,
	`source_text` text NOT NULL,
	`value` real,
	`unit_id` text,
	`base_value` real,
	`base_unit_id` text,
	`confidence` real DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`recipe_instruction_id`) REFERENCES `recipe_instructions`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "recipe_instruction_events_kind_check" CHECK("__new_recipe_instruction_events"."kind" IN ('temperature', 'duration', 'appliance', 'action')),
	CONSTRAINT "recipe_instruction_events_appliance_check" CHECK("__new_recipe_instruction_events"."appliance" IS NULL OR "__new_recipe_instruction_events"."appliance" IN ('oven', 'stovetop', 'microwave', 'air_fryer', 'slow_cooker', 'rice_cooker', 'blender', 'food_processor', 'grill')),
	CONSTRAINT "recipe_instruction_events_unit_pair_check" CHECK((("__new_recipe_instruction_events"."unit_id" IS NULL AND "__new_recipe_instruction_events"."base_unit_id" IS NULL) OR ("__new_recipe_instruction_events"."unit_id" IS NOT NULL AND "__new_recipe_instruction_events"."base_unit_id" IS NOT NULL))),
	CONSTRAINT "recipe_instruction_events_payload_check" CHECK((
	("__new_recipe_instruction_events"."kind" = 'appliance' AND "__new_recipe_instruction_events"."appliance" IS NOT NULL AND "__new_recipe_instruction_events"."value" IS NULL AND "__new_recipe_instruction_events"."unit_id" IS NULL AND "__new_recipe_instruction_events"."base_value" IS NULL AND "__new_recipe_instruction_events"."base_unit_id" IS NULL)
	OR ("__new_recipe_instruction_events"."kind" IN ('temperature', 'duration') AND "__new_recipe_instruction_events"."appliance" IS NULL AND "__new_recipe_instruction_events"."value" IS NOT NULL AND "__new_recipe_instruction_events"."unit_id" IS NOT NULL AND "__new_recipe_instruction_events"."base_value" IS NOT NULL AND "__new_recipe_instruction_events"."base_unit_id" IS NOT NULL)
	OR ("__new_recipe_instruction_events"."kind" = 'action' AND "__new_recipe_instruction_events"."appliance" IS NULL AND "__new_recipe_instruction_events"."value" IS NULL AND "__new_recipe_instruction_events"."unit_id" IS NULL AND "__new_recipe_instruction_events"."base_value" IS NULL AND "__new_recipe_instruction_events"."base_unit_id" IS NULL)
)),
	CONSTRAINT "recipe_instruction_events_confidence_range" CHECK("__new_recipe_instruction_events"."confidence" IS NULL OR ("__new_recipe_instruction_events"."confidence" >= 0 AND "__new_recipe_instruction_events"."confidence" <= 1))
);
--> statement-breakpoint
INSERT INTO `__new_recipe_instruction_events`("id", "recipe_instruction_id", "kind", "appliance", "source_text", "value", "unit_id", "base_value", "base_unit_id", "confidence", "created_at") SELECT "id", "recipe_instruction_id", "kind", "appliance", "source_text", "value", "unit_id", "base_value", "base_unit_id", "confidence", "created_at" FROM `recipe_instruction_events`;--> statement-breakpoint
DROP TABLE `recipe_instruction_events`;--> statement-breakpoint
ALTER TABLE `__new_recipe_instruction_events` RENAME TO `recipe_instruction_events`;--> statement-breakpoint
CREATE INDEX `recipe_instruction_events_instruction_idx` ON `recipe_instruction_events` (`recipe_instruction_id`);--> statement-breakpoint
CREATE TABLE `__new_recipe_nutrition_facts` (
	`id` text PRIMARY KEY NOT NULL,
	`recipe_id` text NOT NULL,
	`nutrient` text NOT NULL,
	`schema_org_property` text NOT NULL,
	`original_text` text NOT NULL,
	`amount` real,
	`unit_id` text,
	`base_amount` real,
	`base_unit_id` text,
	`locale` text DEFAULT 'en-US' NOT NULL,
	`confidence` real DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`recipe_id`) REFERENCES `recipes`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "recipe_nutrition_facts_nutrient_check" CHECK("__new_recipe_nutrition_facts"."nutrient" IN ('calories', 'carbohydrate', 'cholesterol', 'fat', 'fiber', 'protein', 'saturated_fat', 'serving_size', 'sodium', 'sugar', 'trans_fat', 'unsaturated_fat', 'other')),
	CONSTRAINT "recipe_nutrition_facts_unit_pair_check" CHECK((("__new_recipe_nutrition_facts"."unit_id" IS NULL AND "__new_recipe_nutrition_facts"."base_unit_id" IS NULL) OR ("__new_recipe_nutrition_facts"."unit_id" IS NOT NULL AND "__new_recipe_nutrition_facts"."base_unit_id" IS NOT NULL))),
	CONSTRAINT "recipe_nutrition_facts_confidence_range" CHECK("__new_recipe_nutrition_facts"."confidence" IS NULL OR ("__new_recipe_nutrition_facts"."confidence" >= 0 AND "__new_recipe_nutrition_facts"."confidence" <= 1))
);
--> statement-breakpoint
INSERT INTO `__new_recipe_nutrition_facts`("id", "recipe_id", "nutrient", "schema_org_property", "original_text", "amount", "unit_id", "base_amount", "base_unit_id", "locale", "confidence", "created_at", "updated_at") SELECT "id", "recipe_id", "nutrient", "schema_org_property", "original_text", "amount", "unit_id", "base_amount", "base_unit_id", "locale", "confidence", "created_at", "updated_at" FROM `recipe_nutrition_facts`;--> statement-breakpoint
DROP TABLE `recipe_nutrition_facts`;--> statement-breakpoint
ALTER TABLE `__new_recipe_nutrition_facts` RENAME TO `recipe_nutrition_facts`;--> statement-breakpoint
CREATE UNIQUE INDEX `recipe_nutrition_facts_unique` ON `recipe_nutrition_facts` (`recipe_id`,`schema_org_property`);--> statement-breakpoint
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
	`food_household_id` text,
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
INSERT INTO `__new_user_food_preferences`("id", "workos_user_id", "food_id", "food_name", "food_household_id", "preference", "reason", "schema_version", "revision", "created_at", "updated_at", "deleted_at") SELECT "id", "workos_user_id", "food_id", "food_name", CASE WHEN "food_name" IS NOT NULL THEN (SELECT f.`household_id` FROM `foods` f WHERE f.`id` = `user_food_preferences`.`food_id`) END, "preference", "reason", "schema_version", "revision", "created_at", "updated_at", "deleted_at" FROM `user_food_preferences`;--> statement-breakpoint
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
CREATE UNIQUE INDEX `user_unit_display_preferences_unique` ON `user_unit_display_overrides` (`workos_user_id`,`locale`,`preferred_unit_id`);--> statement-breakpoint
-- The purge of a household no longer waits for recipes and meals that use its foods and units.
UPDATE `household_deletion_requests` SET `safe_error_code` = 'purge_claimed' WHERE `safe_error_code` = 'purge_waiting';