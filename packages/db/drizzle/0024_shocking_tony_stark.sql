CREATE TABLE `content_variants` (
	`id` text PRIMARY KEY NOT NULL,
	`master_id` text NOT NULL,
	`variant_id` text NOT NULL,
	`platform` text NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`master_id`) REFERENCES `contents`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`variant_id`) REFERENCES `contents`(`id`) ON UPDATE no action ON DELETE no action
);
