CREATE TABLE `events` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`room` text NOT NULL,
	`who` text NOT NULL,
	`kind` text NOT NULL,
	`at` real NOT NULL,
	`data` text NOT NULL,
	`target` text DEFAULT '' NOT NULL,
	`nonce` text NOT NULL,
	FOREIGN KEY (`room`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `event_idempotency` ON `events` (`room`,`who`,`nonce`);--> statement-breakpoint
CREATE INDEX `events_room_cursor` ON `events` (`room`,`seq`);--> statement-breakpoint
CREATE TABLE `members` (
	`id` text PRIMARY KEY NOT NULL,
	`room` text NOT NULL,
	`name` text NOT NULL,
	`token_hash` text NOT NULL,
	`host` integer DEFAULT 0 NOT NULL,
	`seen` real NOT NULL,
	`joined` real NOT NULL,
	`departed` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`room`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `members_token_hash_unique` ON `members` (`token_hash`);--> statement-breakpoint
CREATE INDEX `members_room` ON `members` (`room`,`seen`);--> statement-breakpoint
CREATE TABLE `rooms` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`created` real NOT NULL,
	`ended` real,
	`locked` integer DEFAULT 0 NOT NULL,
	`invite_hash` text NOT NULL
);
