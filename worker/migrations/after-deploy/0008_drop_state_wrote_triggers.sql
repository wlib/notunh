-- Applied by moving it up into worker/migrations/ once no Worker from before `wrote` is running, and no rollback to one
-- is wanted: until then those Workers write rows without their writer's own stamp, which 0007's triggers give them
-- (docs/rollout.md, docs/deploying.md)
DROP TRIGGER `state_wrote_on_insert`;--> statement-breakpoint
DROP TRIGGER `state_wrote_on_update`;
