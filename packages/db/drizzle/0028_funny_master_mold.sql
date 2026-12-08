CREATE TABLE `work_comments` (
	`id` text PRIMARY KEY NOT NULL,
	`work_id` text NOT NULL,
	`account_id` text NOT NULL,
	`platform` text NOT NULL,
	`platform_comment_id` text NOT NULL,
	`author` text,
	`text` text NOT NULL,
	`like_count` integer DEFAULT 0 NOT NULL,
	`parent_id` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `work_comments_work_cid_idx` ON `work_comments` (`work_id`,`platform_comment_id`);--> statement-breakpoint
CREATE TABLE `work_media` (
	`id` text PRIMARY KEY NOT NULL,
	`work_id` text NOT NULL,
	`account_id` text NOT NULL,
	`platform` text NOT NULL,
	`kind` text DEFAULT 'image' NOT NULL,
	`url` text NOT NULL,
	`local_path` text,
	`idx` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `work_media_work_url_idx` ON `work_media` (`work_id`,`url`);