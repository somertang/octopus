CREATE TABLE `plugin_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`project_id` text NOT NULL,
	`work_id` text NOT NULL,
	`plugin_id` text NOT NULL,
	`plugin_version` text NOT NULL,
	`authorized_materials` text DEFAULT '[]' NOT NULL,
	`input_revision` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`outline_state` text DEFAULT 'pending' NOT NULL,
	`outline` text DEFAULT '{}' NOT NULL,
	`cost_limit` integer DEFAULT 6 NOT NULL,
	`error` text DEFAULT '' NOT NULL,
	`started_at` text,
	`finished_at` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`) REFERENCES `content_projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`work_id`) REFERENCES `content_works`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `plugin_runs_work_idx` ON `plugin_runs` (`work_id`);--> statement-breakpoint
CREATE TABLE `plugin_units` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`unit_id` text NOT NULL,
	`attempt_no` integer DEFAULT 1 NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`provider_task_id` text,
	`idempotency_key` text,
	`payload_digest` text,
	`error` text DEFAULT '' NOT NULL,
	`started_at` text,
	`finished_at` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `plugin_runs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `plugin_units_attempt_uniq` ON `plugin_units` (`run_id`,`unit_id`,`attempt_no`);--> statement-breakpoint
CREATE INDEX `plugin_units_run_idx` ON `plugin_units` (`run_id`);--> statement-breakpoint
CREATE TABLE `plugin_candidates` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`unit_id` text NOT NULL,
	`kind` text NOT NULL,
	`seq` integer DEFAULT 0 NOT NULL,
	`relative_path` text NOT NULL,
	`sha256` text NOT NULL,
	`bytes` integer DEFAULT 0 NOT NULL,
	`mime` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`adopted_revision_id` text,
	`adopted_at` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `plugin_runs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `plugin_candidates_uniq` ON `plugin_candidates` (`run_id`,`unit_id`,`kind`,`seq`);--> statement-breakpoint
CREATE INDEX `plugin_candidates_run_idx` ON `plugin_candidates` (`run_id`);
