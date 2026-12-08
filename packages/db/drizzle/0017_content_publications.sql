CREATE TABLE `content_publications` (
	`id` text PRIMARY KEY NOT NULL,
	`content_id` text NOT NULL,
	`platform` text NOT NULL,
	`state` text DEFAULT 'planned' NOT NULL,
	`planned_at` text,
	`published_at` text,
	`published_title` text,
	`url` text,
	`detail` text,
	`screenshot_path` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`content_id`) REFERENCES `contents`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
CREATE UNIQUE INDEX `content_publications_content_platform_idx` ON `content_publications` (`content_id`, `platform`);
