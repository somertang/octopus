ALTER TABLE `jobs` ADD `mode` text DEFAULT 'once' NOT NULL;--> statement-breakpoint
ALTER TABLE `jobs` ADD `interval_minutes` integer;--> statement-breakpoint
ALTER TABLE `jobs` ADD `weekdays` text;--> statement-breakpoint
ALTER TABLE `jobs` ADD `time` text;--> statement-breakpoint
ALTER TABLE `jobs` ADD `missed_run_policy` text DEFAULT 'skip' NOT NULL;--> statement-breakpoint
ALTER TABLE `jobs` ADD `next_run_at` text;--> statement-breakpoint
ALTER TABLE `jobs` ADD `last_run_at` text;
