CREATE TABLE `deleted_pin_creations` (
	`id` integer PRIMARY KEY NOT NULL,
	`person` text NOT NULL,
	`created` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `deleted_pin_creations_person` ON `deleted_pin_creations` (`person`,`created`);--> statement-breakpoint
CREATE INDEX `deleted_pin_creations_created` ON `deleted_pin_creations` (`created`);