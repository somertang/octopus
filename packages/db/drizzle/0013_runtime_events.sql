CREATE TABLE `runtime_events` (
	`id` text PRIMARY KEY NOT NULL,
	`content_id` text NOT NULL,
	`actor_type` text DEFAULT 'user' NOT NULL,
	`actor_id` text,
	`from_stage` text,
	`from_status` text,
	`to_stage` text NOT NULL,
	`to_status` text NOT NULL,
	`event_type` text NOT NULL,
	`reason` text,
	`payload` text DEFAULT '{}' NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`content_id`) REFERENCES `contents`(`id`) ON UPDATE no action ON DELETE cascade
);
