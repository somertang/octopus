CREATE TABLE `workspace_tabs` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text DEFAULT 'account' NOT NULL,
	`account_id` text,
	`label` text NOT NULL,
	`route` text,
	`last_path` text DEFAULT '/today' NOT NULL,
	`pinned` integer DEFAULT false NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `accounts` ADD `ch` text;--> statement-breakpoint
ALTER TABLE `accounts` ADD `description` text;--> statement-breakpoint
ALTER TABLE `accounts` ADD `color` text;