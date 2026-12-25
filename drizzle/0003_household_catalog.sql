ALTER TABLE `food_aliases` ADD `household_id` text REFERENCES households(household_id) ON DELETE cascade;--> statement-breakpoint
CREATE INDEX `food_aliases_household_idx` ON `food_aliases` (`household_id`);--> statement-breakpoint
ALTER TABLE `food_weights` ADD `household_id` text REFERENCES households(household_id) ON DELETE cascade;--> statement-breakpoint
CREATE INDEX `food_weights_household_idx` ON `food_weights` (`household_id`);--> statement-breakpoint
ALTER TABLE `foods` ADD `household_id` text REFERENCES households(household_id) ON DELETE cascade;--> statement-breakpoint
CREATE INDEX `foods_household_idx` ON `foods` (`household_id`);--> statement-breakpoint
ALTER TABLE `unit_aliases` ADD `household_id` text REFERENCES households(household_id) ON DELETE cascade;--> statement-breakpoint
CREATE INDEX `unit_aliases_household_idx` ON `unit_aliases` (`household_id`);--> statement-breakpoint
ALTER TABLE `units` ADD `household_id` text REFERENCES households(household_id) ON DELETE cascade;--> statement-breakpoint
CREATE INDEX `units_household_idx` ON `units` (`household_id`);
