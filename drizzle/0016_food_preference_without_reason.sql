ALTER TABLE `user_food_preferences` DROP COLUMN `reason`;--> statement-breakpoint
-- The change log keeps a copy of every preference, so the reasons go there too.
UPDATE `sync_changes` SET `payload` = json_remove(`payload`, '$.payload.aggregate.reason')
WHERE `entity_kind` = 'userFoodPreference';
