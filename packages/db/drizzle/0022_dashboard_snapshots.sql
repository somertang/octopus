CREATE TABLE IF NOT EXISTS `dashboard_snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`platform` text NOT NULL,
	`dashboard_type` text NOT NULL,
	`day` text NOT NULL,
	`payload_json` text NOT NULL,
	`collected_at` text NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `dashboard_snapshots_account_type_day_idx` ON `dashboard_snapshots` (`account_id`,`dashboard_type`,`day`);
