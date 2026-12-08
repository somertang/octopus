CREATE TABLE `content_metrics` (
	`id` text PRIMARY KEY NOT NULL,
	`content_id` text NOT NULL,
	`account_id` text NOT NULL,
	`platform` text NOT NULL,
	`day` text NOT NULL,
	`views` integer,
	`likes` integer,
	`comments` integer,
	`favorites` integer,
	`shares` integer,
	`extra` text DEFAULT '{}' NOT NULL,
	`source` text DEFAULT 'manual' NOT NULL,
	`collected_at` text NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`content_id`) REFERENCES `contents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
CREATE UNIQUE INDEX `content_metrics_content_platform_day_idx` ON `content_metrics` (`content_id`, `platform`, `day`);--> statement-breakpoint
CREATE TABLE `content_metric_samples` (
	`id` text PRIMARY KEY NOT NULL,
	`content_id` text NOT NULL,
	`platform` text NOT NULL,
	`ts` text NOT NULL,
	`views` integer,
	`likes` integer,
	`comments` integer,
	`favorites` integer,
	`shares` integer,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`content_id`) REFERENCES `contents`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
CREATE UNIQUE INDEX `content_metric_samples_content_platform_ts_idx` ON `content_metric_samples` (`content_id`, `platform`, `ts`);--> statement-breakpoint
CREATE TABLE `account_followers` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`platform` text NOT NULL,
	`day` text NOT NULL,
	`total` integer NOT NULL,
	`gain` integer,
	`loss` integer,
	`source` text DEFAULT 'manual' NOT NULL,
	`collected_at` text NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
CREATE UNIQUE INDEX `account_followers_account_platform_day_idx` ON `account_followers` (`account_id`, `platform`, `day`);
