CREATE TABLE `household_pictures` (
	`household_id` text NOT NULL,
	`picture_id` text NOT NULL,
	`owner_user_id` text,
	PRIMARY KEY(`household_id`, `picture_id`, `owner_user_id`),
	FOREIGN KEY (`household_id`) REFERENCES `households`(`household_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`workos_user_id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `household_pictures_picture_idx` ON `household_pictures` (`picture_id`);--> statement-breakpoint
CREATE INDEX `household_pictures_owner_idx` ON `household_pictures` (`owner_user_id`);--> statement-breakpoint
CREATE TABLE `pictures` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_user_id` text,
	`uploaded_at` text NOT NULL,
	`deleting_since` text,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`workos_user_id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `pictures_owner_idx` ON `pictures` (`owner_user_id`);--> statement-breakpoint
CREATE INDEX `pictures_deleting_idx` ON `pictures` (`deleting_since`) WHERE "pictures"."deleting_since" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `meals_image_idx` ON `meals` (`image_url`) WHERE "meals"."image_url" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `recipe_versions_image_idx` ON `recipe_versions` ("recipe" ->> '$.imageUrl');--> statement-breakpoint
CREATE INDEX `recipes_image_idx` ON `recipes` (`image_url`) WHERE "recipes"."image_url" IS NOT NULL;