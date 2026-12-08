CREATE TABLE `legacy_content_links` (
	`id` text PRIMARY KEY NOT NULL,
	`legacy_content_id` text,
	`project_id` text,
	`work_id` text,
	`match_method` text DEFAULT 'unresolved' NOT NULL,
	`evidence` text DEFAULT '' NOT NULL,
	`migrated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `content_projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`work_id`) REFERENCES `content_works`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `legacy_content_links_legacy_idx` ON `legacy_content_links` (`legacy_content_id`);--> statement-breakpoint
CREATE TABLE `work_campaigns` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`work_id` text NOT NULL,
	`account_id` text NOT NULL,
	`platform` text NOT NULL,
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
	`legacy_id` text,
	`legacy_source` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`work_id`) REFERENCES `content_works`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `work_campaigns_key_idx` ON `work_campaigns` (`campaign_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `work_campaigns_work_idx` ON `work_campaigns` (`work_id`);--> statement-breakpoint
CREATE TABLE `work_metric_daily` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`work_id` text NOT NULL,
	`publication_id` text,
	`adaptation_id` text,
	`account_id` text,
	`platform` text NOT NULL,
	`scope_key` text NOT NULL,
	`day` text NOT NULL,
	`views` integer,
	`likes` integer,
	`comments` integer,
	`favorites` integer,
	`shares` integer,
	`extra` text DEFAULT '{}' NOT NULL,
	`source` text DEFAULT 'manual' NOT NULL,
	`collected_at` text NOT NULL,
	`legacy_id` text,
	`legacy_source` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`work_id`) REFERENCES `content_works`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`publication_id`) REFERENCES `work_publications`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`adaptation_id`) REFERENCES `platform_adaptations`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `work_metric_daily_scope_platform_day_idx` ON `work_metric_daily` (`scope_key`,`platform`,`day`);--> statement-breakpoint
CREATE TABLE `work_metric_samples` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`work_id` text NOT NULL,
	`publication_id` text,
	`adaptation_id` text,
	`account_id` text,
	`platform` text NOT NULL,
	`scope_key` text NOT NULL,
	`ts` text NOT NULL,
	`views` integer,
	`likes` integer,
	`comments` integer,
	`favorites` integer,
	`shares` integer,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`work_id`) REFERENCES `content_works`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`publication_id`) REFERENCES `work_publications`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`adaptation_id`) REFERENCES `platform_adaptations`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `work_metric_samples_scope_platform_ts_idx` ON `work_metric_samples` (`scope_key`,`platform`,`ts`);--> statement-breakpoint
CREATE TABLE `work_publication_events` (
	`id` text PRIMARY KEY NOT NULL,
	`publication_id` text NOT NULL,
	`from_state` text,
	`to_state` text NOT NULL,
	`event_type` text NOT NULL,
	`detail` text,
	`payload_json` text DEFAULT '{}' NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`publication_id`) REFERENCES `work_publications`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `work_publication_events_publication_idx` ON `work_publication_events` (`publication_id`);--> statement-breakpoint
CREATE TABLE `work_publications` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`work_id` text NOT NULL,
	`revision_id` text NOT NULL,
	`adaptation_id` text,
	`package_id` text,
	`account_id` text NOT NULL,
	`platform` text NOT NULL,
	`content_type` text NOT NULL,
	`state` text DEFAULT 'planned' NOT NULL,
	`planned_at` text,
	`published_at` text,
	`published_title` text,
	`url` text,
	`external_id` text,
	`platform_media_id` text,
	`snapshot_json` text DEFAULT '{}' NOT NULL,
	`screenshot_path` text,
	`detail` text,
	`attempt_count` integer DEFAULT 0 NOT NULL,
	`idempotency_key` text NOT NULL,
	`legacy_id` text,
	`legacy_source` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`work_id`) REFERENCES `content_works`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`revision_id`) REFERENCES `content_work_revisions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`adaptation_id`) REFERENCES `platform_adaptations`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `work_publications_workspace_idem_idx` ON `work_publications` (`workspace_id`,`idempotency_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `work_publications_workspace_external_idx` ON `work_publications` (`workspace_id`,`external_id`);--> statement-breakpoint
CREATE INDEX `work_publications_work_idx` ON `work_publications` (`work_id`);--> statement-breakpoint
CREATE INDEX `work_publications_account_platform_idx` ON `work_publications` (`account_id`,`platform`);