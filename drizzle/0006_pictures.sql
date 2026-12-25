CREATE TABLE `household_pictures` (
	`household_id` text NOT NULL,
	`picture_id` text NOT NULL,
	PRIMARY KEY(`household_id`, `picture_id`),
	FOREIGN KEY (`household_id`) REFERENCES `households`(`household_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`picture_id`) REFERENCES `pictures`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `household_pictures_picture_idx` ON `household_pictures` (`picture_id`);--> statement-breakpoint
CREATE TABLE `pictures` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_user_id` text,
	`content_type` text NOT NULL,
	`bytes` integer NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`workos_user_id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "pictures_content_type_check" CHECK("pictures"."content_type" IN ('image/webp', 'image/jpeg'))
);
--> statement-breakpoint
CREATE INDEX `pictures_owner_idx` ON `pictures` (`owner_user_id`);--> statement-breakpoint
CREATE INDEX `meals_image_idx` ON `meals` (`image_url`) WHERE "meals"."image_url" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `recipe_versions_image_idx` ON `recipe_versions` ("recipe" ->> '$.imageUrl');--> statement-breakpoint
CREATE INDEX `recipes_image_idx` ON `recipes` (`image_url`) WHERE "recipes"."image_url" IS NOT NULL;