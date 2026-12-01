-- Each code sent, one row a send, beside emails' one attempt, which the Worker before still writes and reads until
-- it's gone; this Worker writes codes alone, so neither sees the other's (docs/rollout.md)
CREATE TABLE `codes` (
	`id` integer PRIMARY KEY NOT NULL,
	`address` text NOT NULL,
	`device` text NOT NULL,
	`code` text NOT NULL,
	`token` text NOT NULL,
	`sent` integer NOT NULL,
	`tries` integer DEFAULT 0 NOT NULL,
	`spent` integer
);
--> statement-breakpoint
CREATE INDEX `codes_address` ON `codes` (`address`,`sent`);--> statement-breakpoint
CREATE INDEX `codes_device` ON `codes` (`device`);--> statement-breakpoint
CREATE UNIQUE INDEX `codes_token` ON `codes` (`token`);