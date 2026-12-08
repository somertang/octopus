CREATE TABLE `platform_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`platform` text NOT NULL,
	`content_type` text NOT NULL,
	`account_condition` text DEFAULT '' NOT NULL,
	`required_outputs` text DEFAULT '[]' NOT NULL,
	`required_fields` text DEFAULT '[]' NOT NULL,
	`constraints` text DEFAULT '{}' NOT NULL,
	`status` text DEFAULT 'unverified' NOT NULL,
	`source` text DEFAULT '待核验' NOT NULL,
	`verified_at` text,
	`version` text DEFAULT 'v0' NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `platform_rules_key` ON `platform_rules` (`platform`,`content_type`,`version`);--> statement-breakpoint
CREATE TABLE `platform_adaptations` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`work_id` text NOT NULL,
	`revision_id` text NOT NULL,
	`rule_id` text NOT NULL,
	`platform` text NOT NULL,
	`content_type` text NOT NULL,
	`account_id` text,
	`title` text DEFAULT '' NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`body` text DEFAULT '' NOT NULL,
	`tags` text DEFAULT '[]' NOT NULL,
	`media_refs` text DEFAULT '[]' NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`package_id` text,
	`package_path` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`work_id`) REFERENCES `content_works`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`revision_id`) REFERENCES `content_work_revisions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`rule_id`) REFERENCES `platform_rules`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `platform_adaptations_work_idx` ON `platform_adaptations` (`work_id`);
