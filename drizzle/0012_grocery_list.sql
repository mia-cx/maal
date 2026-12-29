CREATE TABLE `grocery_items` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`food_id` text,
	`label` text NOT NULL,
	`quantity` real,
	`unit_id` text,
	`bought_at` text,
	`schema_version` integer DEFAULT 1 NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`deleted_at` text,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`household_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "grocery_items_quantity_check" CHECK("grocery_items"."quantity" IS NULL OR "grocery_items"."quantity" > 0)
);
--> statement-breakpoint
CREATE INDEX `grocery_items_household_idx` ON `grocery_items` (`household_id`);--> statement-breakpoint
CREATE INDEX `grocery_items_food_idx` ON `grocery_items` (`food_id`);--> statement-breakpoint
CREATE TABLE `grocery_marks` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`meal_id` text NOT NULL,
	`food_id` text,
	`label` text NOT NULL,
	`kind` text NOT NULL,
	`action` text NOT NULL,
	`quantity` real,
	`unit_id` text,
	`unit_label` text,
	`schema_version` integer DEFAULT 1 NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`deleted_at` text,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`household_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "grocery_marks_kind_check" CHECK("grocery_marks"."kind" IN ('purchase', 'choice')),
	CONSTRAINT "grocery_marks_action_check" CHECK("grocery_marks"."action" IN ('bought', 'home', 'list', 'removed', 'undone')),
	CONSTRAINT "grocery_marks_quantity_check" CHECK("grocery_marks"."quantity" IS NULL OR "grocery_marks"."quantity" > 0)
);
--> statement-breakpoint
CREATE INDEX `grocery_marks_household_idx` ON `grocery_marks` (`household_id`);--> statement-breakpoint
CREATE INDEX `grocery_marks_food_idx` ON `grocery_marks` (`food_id`);--> statement-breakpoint
CREATE TABLE `pantry_items` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`food_id` text NOT NULL,
	`status` text NOT NULL,
	`place` text NOT NULL,
	`quantity` real,
	`unit_id` text,
	`counted_at` text,
	`bought_at` text,
	`schema_version` integer DEFAULT 1 NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`deleted_at` text,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`household_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "pantry_items_status_check" CHECK("pantry_items"."status" IN ('have', 'low', 'out')),
	CONSTRAINT "pantry_items_place_check" CHECK("pantry_items"."place" IN ('pantry', 'fridge', 'freezer')),
	CONSTRAINT "pantry_items_quantity_check" CHECK("pantry_items"."quantity" IS NULL OR "pantry_items"."quantity" > 0),
	CONSTRAINT "pantry_items_counted_check" CHECK((("pantry_items"."quantity" IS NULL AND "pantry_items"."counted_at" IS NULL) OR ("pantry_items"."quantity" IS NOT NULL AND "pantry_items"."counted_at" IS NOT NULL)))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pantry_items_household_food_unique` ON `pantry_items` (`household_id`,`food_id`);--> statement-breakpoint
CREATE INDEX `pantry_items_food_idx` ON `pantry_items` (`food_id`);