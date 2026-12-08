-- P3b-5：先解耦保留表，再按二级依赖顺序删除旧表。
-- 前置：runMigrations 在事务前拒绝非空旧表与非 spec 旧 FTS。
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_materials` (
	`id` text PRIMARY KEY NOT NULL,
	`topic_id` text,
	`radar_item_id` text,
	`url` text,
	`title` text,
	`excerpt` text,
	`facts` text DEFAULT '{}' NOT NULL,
	`credibility` real,
	`fetched_at` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`topic_id`) REFERENCES `topics`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_materials`("id", "topic_id", "radar_item_id", "url", "title", "excerpt", "facts", "credibility", "fetched_at", "created_at", "updated_at") SELECT "id", "topic_id", "radar_item_id", "url", "title", "excerpt", "facts", "credibility", "fetched_at", "created_at", "updated_at" FROM `materials`;--> statement-breakpoint
DROP TABLE `materials`;--> statement-breakpoint
ALTER TABLE `__new_materials` RENAME TO `materials`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE TABLE `__new_radar_items` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`source_kind` text NOT NULL,
	`source_name` text NOT NULL,
	`title` text NOT NULL,
	`url` text,
	`excerpt` text,
	`rank` integer,
	`rank_diff` integer,
	`heat` text,
	`category` text,
	`merged_sources` text DEFAULT '[]' NOT NULL,
	`score` real,
	`score_parts` text DEFAULT '{}' NOT NULL,
	`score_reason` text,
	`summary` text,
	`tags` text DEFAULT '[]' NOT NULL,
	`angles` text DEFAULT '[]' NOT NULL,
	`enrichment` text DEFAULT '{}' NOT NULL,
	`risk` text DEFAULT 'none' NOT NULL,
	`starred` integer DEFAULT false NOT NULL,
	`fetched_at` text NOT NULL,
	`published_at` text,
	`status` text DEFAULT 'new' NOT NULL,
	`topic_id` text,
	`project_id` text,
	`ignored_on` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`topic_id`) REFERENCES `topics`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`) REFERENCES `content_projects`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_radar_items`("id", "account_id", "source_kind", "source_name", "title", "url", "excerpt", "rank", "rank_diff", "heat", "category", "merged_sources", "score", "score_parts", "score_reason", "summary", "tags", "angles", "enrichment", "risk", "starred", "fetched_at", "published_at", "status", "topic_id", "project_id", "ignored_on", "created_at", "updated_at") SELECT "id", "account_id", "source_kind", "source_name", "title", "url", "excerpt", "rank", "rank_diff", "heat", "category", "merged_sources", "score", "score_parts", "score_reason", "summary", "tags", "angles", "enrichment", "risk", "starred", "fetched_at", "published_at", "status", "topic_id", "project_id", "ignored_on", "created_at", "updated_at" FROM `radar_items`;--> statement-breakpoint
DROP TABLE `radar_items`;--> statement-breakpoint
ALTER TABLE `__new_radar_items` RENAME TO `radar_items`;--> statement-breakpoint
CREATE UNIQUE INDEX `radar_items_account_url_idx` ON `radar_items` (`account_id`,`url`);--> statement-breakpoint
CREATE UNIQUE INDEX `radar_items_account_title_idx` ON `radar_items` (`account_id`,`title`);--> statement-breakpoint
CREATE TABLE `__new_reference_items` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`blogger_id` text,
	`kind` text NOT NULL,
	`platform` text NOT NULL,
	`external_id` text,
	`source_url` text NOT NULL,
	`dedup_key` text NOT NULL,
	`title` text NOT NULL,
	`author_name` text,
	`author_handle` text,
	`author_avatar_url` text,
	`author_homepage_url` text,
	`excerpt` text,
	`content_md` text DEFAULT '' NOT NULL,
	`cover_url` text,
	`local_cover_path` text,
	`media_json` text DEFAULT '[]' NOT NULL,
	`stats_json` text DEFAULT '{}' NOT NULL,
	`comments_json` text DEFAULT '[]' NOT NULL,
	`tags` text DEFAULT '[]' NOT NULL,
	`analysis_json` text DEFAULT '{}' NOT NULL,
	`starred` integer DEFAULT false NOT NULL,
	`published_at` text,
	`captured_at` text NOT NULL,
	`launched_topic_id` text,
	`launched_project_id` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`blogger_id`) REFERENCES `reference_bloggers`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`launched_topic_id`) REFERENCES `topics`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`launched_project_id`) REFERENCES `content_projects`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
INSERT INTO `__new_reference_items`("id", "account_id", "blogger_id", "kind", "platform", "external_id", "source_url", "dedup_key", "title", "author_name", "author_handle", "author_avatar_url", "author_homepage_url", "excerpt", "content_md", "cover_url", "local_cover_path", "media_json", "stats_json", "comments_json", "tags", "analysis_json", "starred", "published_at", "captured_at", "launched_topic_id", "launched_project_id", "created_at", "updated_at") SELECT "id", "account_id", "blogger_id", "kind", "platform", "external_id", "source_url", "dedup_key", "title", "author_name", "author_handle", "author_avatar_url", "author_homepage_url", "excerpt", "content_md", "cover_url", "local_cover_path", "media_json", "stats_json", "comments_json", "tags", "analysis_json", "starred", "published_at", "captured_at", "launched_topic_id", "launched_project_id", "created_at", "updated_at" FROM `reference_items`;--> statement-breakpoint
DROP TABLE `reference_items`;--> statement-breakpoint
ALTER TABLE `__new_reference_items` RENAME TO `reference_items`;--> statement-breakpoint
CREATE UNIQUE INDEX `reference_items_account_dedup_idx` ON `reference_items` (`account_id`,`dedup_key`);--> statement-breakpoint
ALTER TABLE `topic_targets` DROP COLUMN `content_id`;--> statement-breakpoint
CREATE VIRTUAL TABLE IF NOT EXISTS fts_docs USING fts5(
  entity_type UNINDEXED, entity_id UNINDEXED, account_id UNINDEXED,
  title, body, tokenize = 'trigram'
);--> statement-breakpoint
INSERT INTO fts_docs_v2 (entity_type,entity_id,account_id,workspace_id,title,body)
SELECT 'spec', id, account_id, workspace_id, kind || ' v' || version, body FROM specs;--> statement-breakpoint
DROP TABLE fts_docs;--> statement-breakpoint
DROP TABLE metric_snapshots;--> statement-breakpoint
DROP TABLE publish_records;--> statement-breakpoint
DROP TABLE artifacts;--> statement-breakpoint
DROP TABLE qc_reports;--> statement-breakpoint
DROP TABLE content_variants;--> statement-breakpoint
DROP TABLE reviews;--> statement-breakpoint
DROP TABLE content_metrics;--> statement-breakpoint
DROP TABLE content_metric_samples;--> statement-breakpoint
DROP TABLE content_publications;--> statement-breakpoint
DROP TABLE content_campaigns;--> statement-breakpoint
DROP TABLE contents;