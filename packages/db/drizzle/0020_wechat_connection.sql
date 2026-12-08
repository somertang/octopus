CREATE TABLE `account_wechat_configs` (
	`account_id` text PRIMARY KEY NOT NULL,
	`app_id` text NOT NULL,
	`app_secret_enc` text NOT NULL,
	`status` text DEFAULT 'unconfigured' NOT NULL,
	`status_message` text,
	`verified_name` text,
	`last_egress_ip` text,
	`connected_at` text,
	`checked_at` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `content_publications` ADD `platform_media_id` text;