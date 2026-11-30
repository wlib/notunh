ALTER TABLE `state` ADD `wrote` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Every row's writer's own stamp is its stamp, as the Worker before never had to clamp it but against its own clock
UPDATE `state` SET `wrote` = `at`;--> statement-breakpoint
-- The Worker before, still running between this and the deploy, writes a row's value, stamp and writer but not its
-- writer's own stamp, which would leave a row of one device with another's. Each such write is given its own stamp as
-- its writer's, as rows are above, until after-deploy/0008_drop_state_wrote_triggers.sql drops these once that Worker
-- is gone (docs/rollout.md). This Worker always writes `wrote`, and so changes it
CREATE TRIGGER `state_wrote_on_insert` AFTER INSERT ON `state` WHEN NEW.`wrote` = 0 AND NEW.`at` != 0 BEGIN
  UPDATE `state` SET `wrote` = NEW.`at` WHERE `person` = NEW.`person` AND `key` = NEW.`key`;
END;--> statement-breakpoint
CREATE TRIGGER `state_wrote_on_update` AFTER UPDATE ON `state` WHEN NEW.`wrote` = OLD.`wrote` AND (NEW.`by` != OLD.`by` OR NEW.`at` != OLD.`at`) BEGIN
  UPDATE `state` SET `wrote` = NEW.`at` WHERE `person` = NEW.`person` AND `key` = NEW.`key`;
END;
