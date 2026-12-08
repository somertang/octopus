CREATE TABLE `work_folders` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`name` text NOT NULL,
	`parent_id` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `works` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`workspace_id` text,
	`platform` text NOT NULL,
	`platform_work_id` text NOT NULL,
	`title` text,
	`cover_url` text,
	`work_url` text,
	`published_at` text,
	`like_count` text,
	`comment_count` text,
	`collect_count` text,
	`share_count` text,
	`play_count` text,
	`raw_json` text,
	`first_seen_at` text NOT NULL,
	`last_synced_at` text NOT NULL,
	`folder_id` text,
	`linked_content_id` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`folder_id`) REFERENCES `work_folders`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `works_account_platform_work_idx` ON `works` (`account_id`,`platform_work_id`);--> statement-breakpoint
ALTER TABLE `accounts` ADD `homepage_url` text;--> statement-breakpoint
ALTER TABLE `accounts` ADD `platform_user_id` text;--> statement-breakpoint
ALTER TABLE `accounts` ADD `avatar_url` text;--> statement-breakpoint
ALTER TABLE `accounts` ADD `follower_count` text;--> statement-breakpoint
ALTER TABLE `accounts` ADD `like_count` text;--> statement-breakpoint
ALTER TABLE `accounts` ADD `work_count` text;--> statement-breakpoint
ALTER TABLE `accounts` ADD `last_synced_at` text;--> statement-breakpoint
ALTER TABLE `accounts` ADD `sync_status` text;--> statement-breakpoint
ALTER TABLE `accounts` ADD `sync_warning` text;