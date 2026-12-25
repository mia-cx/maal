ALTER TABLE `household_memberships` ADD `revision` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
-- A departure once left meals following the leaver's recipes. None does any more, and this ends what
-- is left: such a meal keeps its place and date, and the last title it had itself. It gets nothing of
-- the recipe, because nobody can tell afterwards what the household was allowed to see.
CREATE TABLE `ended_links` AS SELECT m.`id`, m.`household_id` FROM `meals` m
WHERE m.`followed_recipe_id` IS NOT NULL AND NOT EXISTS (
 SELECT 1 FROM `household_memberships` hm
 WHERE hm.`household_id` = m.`household_id` AND hm.`status` = 'active' AND hm.`workos_user_id` IN (
  SELECT `owner_user_id` FROM `recipes` WHERE `id` = m.`followed_recipe_id`
  UNION SELECT `owner_user_id` FROM `recipe_versions` WHERE `recipe_id` = m.`followed_recipe_id`));--> statement-breakpoint
UPDATE `meals` SET `followed_recipe_id` = NULL, `source_recipe_id` = NULL,
 `source_imported_at` = `created_at`,
 `title` = COALESCE((SELECT json_extract(c.`payload`, '$.payload.aggregate.title') FROM `sync_changes` c
  WHERE c.`audience_kind` = 'household' AND c.`audience_id` = `meals`.`household_id`
  AND c.`entity_kind` = 'meal' AND c.`entity_id` = `meals`.`id`
  AND json_extract(c.`payload`, '$.payload.aggregate.title') IS NOT NULL
  ORDER BY c.`seq` DESC LIMIT 1), 'Meal')
WHERE `id` IN (SELECT `id` FROM `ended_links`);--> statement-breakpoint
-- The devices of these households load everything again: the marker takes a sequence none of them has
-- reached, so every cursor is behind the new floor.
INSERT INTO `sync_changes` (`mutation_id`, `actor_user_id`, `origin_device_id`, `audience_kind`,
 `audience_id`, `entity_kind`, `entity_id`, `conflict_group`, `operation`, `resulting_revision`,
 `occurred_at`, `payload`)
SELECT DISTINCT 'ended links ' || `household_id`, '', '', 'household', `household_id`, 'household',
 `household_id`, 'settings', 'upsert', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), '{}'
FROM `ended_links`;--> statement-breakpoint
UPDATE `sync_scope_state` SET `bootstrap_generation` = `bootstrap_generation` + 1,
 `earliest_retained_sequence` = (SELECT `seq` FROM `sync_changes`
  WHERE `mutation_id` = 'ended links ' || `sync_scope_state`.`audience_id`),
 `latest_sequence` = (SELECT `seq` FROM `sync_changes`
  WHERE `mutation_id` = 'ended links ' || `sync_scope_state`.`audience_id`)
WHERE `audience_kind` = 'household'
 AND `audience_id` IN (SELECT `household_id` FROM `ended_links`);--> statement-breakpoint
DELETE FROM `sync_changes` WHERE `mutation_id` LIKE 'ended links %';--> statement-breakpoint
DROP TABLE `ended_links`;
