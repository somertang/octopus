CREATE TABLE `radar_items` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`source_kind` text NOT NULL,
	`source_name` text NOT NULL,
	`title` text NOT NULL,
	`url` text,
	`excerpt` text,
	`rank` integer,
	`heat` text,
	`category` text,
	`merged_sources` text DEFAULT '[]' NOT NULL,
	`score` real,
	`score_parts` text DEFAULT '{}' NOT NULL,
	`score_reason` text,
	`summary` text,
	`tags` text DEFAULT '[]' NOT NULL,
	`angles` text DEFAULT '[]' NOT NULL,
	`enrichment` text DEFAULT '{}' NOT NULL,
	`risk` text DEFAULT 'none' NOT NULL,
	`fetched_at` text NOT NULL,
	`published_at` text,
	`status` text DEFAULT 'new' NOT NULL,
	`topic_id` text,
	`content_id` text,
	`ignored_on` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`topic_id`) REFERENCES `topics`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`content_id`) REFERENCES `contents`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `radar_items_account_url_idx` ON `radar_items` (`account_id`,`url`);--> statement-breakpoint
CREATE UNIQUE INDEX `radar_items_account_title_idx` ON `radar_items` (`account_id`,`title`);--> statement-breakpoint
CREATE TABLE `radar_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text,
	`started_at` text NOT NULL,
	`finished_at` text,
	`status` text DEFAULT 'running' NOT NULL,
	`fetched` integer DEFAULT 0 NOT NULL,
	`after_url_dedup` integer DEFAULT 0 NOT NULL,
	`after_topic_dedup` integer DEFAULT 0 NOT NULL,
	`scored` integer DEFAULT 0 NOT NULL,
	`passed` integer DEFAULT 0 NOT NULL,
	`source_report` text DEFAULT '[]' NOT NULL,
	`error` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `radar_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`url` text,
	`account_id` text,
	`enabled` integer DEFAULT true NOT NULL,
	`fetch_limit` integer DEFAULT 20 NOT NULL,
	`category` text,
	`last_run_at` text,
	`last_status` text DEFAULT 'never' NOT NULL,
	`last_error` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
