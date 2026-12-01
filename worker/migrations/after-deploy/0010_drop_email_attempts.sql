-- Applied by moving it up into worker/migrations/ once no Worker from before `codes` is running, and no rollback to one
-- is wanted: until then those Workers keep their one attempt at an address in these columns, which this Worker never
-- reads or writes (docs/rollout.md, docs/deploying.md)
ALTER TABLE `emails` DROP COLUMN `pending`;--> statement-breakpoint
ALTER TABLE `emails` DROP COLUMN `code`;--> statement-breakpoint
ALTER TABLE `emails` DROP COLUMN `expires`;--> statement-breakpoint
ALTER TABLE `emails` DROP COLUMN `tries`;