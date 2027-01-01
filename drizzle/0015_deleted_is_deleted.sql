CREATE INDEX `meal_check_ins_version_idx` ON `meal_check_ins` (`recipe_version_id`) WHERE "meal_check_ins"."recipe_version_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `sync_changes_retention_idx` ON `sync_changes` (`audience_kind`,`tombstone_expires_at`,`received_at`);--> statement-breakpoint
-- A check-in that was deleted before kept its answers and its recipe version. Now they go with it.
UPDATE `meal_check_ins` SET `verdict` = 'neutral', `cook_time_minutes` = NULL, `reason` = NULL,
 `recipe_version_id` = NULL WHERE `deleted_at` IS NOT NULL;--> statement-breakpoint
UPDATE `sync_changes` SET `payload` = json_set(`payload`,
 '$.payload.aggregate.verdict', 'neutral', '$.payload.aggregate.cookTimeMinutes', NULL,
 '$.payload.aggregate.reason', NULL, '$.payload.aggregate.recipeVersionId', NULL)
WHERE `entity_kind` = 'meal_check_in' AND `operation` = 'delete';
