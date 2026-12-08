CREATE TABLE IF NOT EXISTS `content_campaigns` (
	`id` text PRIMARY KEY NOT NULL,
	`content_id` text NOT NULL,
	`account_id` text NOT NULL,
	`campaign_key` text NOT NULL,
	`target_url` text NOT NULL,
	`tracked_url` text NOT NULL,
	`shop_name` text,
	`clicks` integer DEFAULT 0 NOT NULL,
	`leads` integer DEFAULT 0 NOT NULL,
	`orders` integer DEFAULT 0 NOT NULL,
	`gross_amount_cents` integer DEFAULT 0 NOT NULL,
	`refund_amount_cents` integer DEFAULT 0 NOT NULL,
	`net_amount_cents` integer DEFAULT 0 NOT NULL,
	`source` text DEFAULT 'manual' NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`content_id`) REFERENCES `contents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `content_campaigns_campaign_key_idx` ON `content_campaigns` (`campaign_key`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `content_campaigns_content_id_idx` ON `content_campaigns` (`content_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `conversion_daily` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`day` text NOT NULL,
	`shop_name` text DEFAULT '' NOT NULL,
	`visitors` integer DEFAULT 0 NOT NULL,
	`leads` integer DEFAULT 0 NOT NULL,
	`orders` integer DEFAULT 0 NOT NULL,
	`gross_amount_cents` integer DEFAULT 0 NOT NULL,
	`refund_amount_cents` integer DEFAULT 0 NOT NULL,
	`net_amount_cents` integer DEFAULT 0 NOT NULL,
	`source` text DEFAULT 'manual' NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `conversion_daily_account_day_idx` ON `conversion_daily` (`account_id`,`day`);
