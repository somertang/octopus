PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_ip_characters` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text DEFAULT 'ws_default' NOT NULL,
	`account_id` text,
	`name` text NOT NULL,
	`role_tag` text,
	`description` text,
	`ref_asset_ids` text DEFAULT '[]' NOT NULL,
	`style_notes` text,
	`active` integer DEFAULT true NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_ip_characters`("id", "workspace_id", "account_id", "name", "role_tag", "description", "ref_asset_ids", "style_notes", "active", "sort_order", "created_at", "updated_at")
SELECT "id",
	COALESCE(
		(SELECT a."workspace_id" FROM `accounts` a WHERE a."id" = `ip_characters`.`account_id`),
		(SELECT w."id" FROM `workspaces` w ORDER BY w."sort_order" LIMIT 1)
	),
	"account_id", "name", "role_tag", "description", "ref_asset_ids", "style_notes", "active", "sort_order", "created_at", "updated_at"
FROM `ip_characters`;
--> statement-breakpoint
DROP TABLE `ip_characters`;--> statement-breakpoint
ALTER TABLE `__new_ip_characters` RENAME TO `ip_characters`;--> statement-breakpoint
CREATE TABLE `__new_series` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text DEFAULT 'ws_default' NOT NULL,
	`account_id` text,
	`name` text NOT NULL,
	`code_prefix` text NOT NULL,
	`next_no` integer DEFAULT 1 NOT NULL,
	`collection_name` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_series`("id", "workspace_id", "account_id", "name", "code_prefix", "next_no", "collection_name", "created_at", "updated_at")
SELECT "id",
	COALESCE(
		(SELECT a."workspace_id" FROM `accounts` a WHERE a."id" = `series`.`account_id`),
		(SELECT w."id" FROM `workspaces` w ORDER BY w."sort_order" LIMIT 1)
	),
	"account_id", "name", "code_prefix", "next_no", "collection_name", "created_at", "updated_at"
FROM `series`;
--> statement-breakpoint
DROP TABLE `series`;--> statement-breakpoint
ALTER TABLE `__new_series` RENAME TO `series`;--> statement-breakpoint
CREATE TABLE `__new_specs` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text DEFAULT 'ws_default' NOT NULL,
	`account_id` text,
	`scope` text DEFAULT 'workspace' NOT NULL,
	`kind` text NOT NULL,
	`title` text,
	`spec_group` text,
	`version` integer NOT NULL,
	`body` text NOT NULL,
	`active` integer DEFAULT false NOT NULL,
	`archived` integer DEFAULT false NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
-- 按确认口径：specs 旧配置（含归档版本）全部不迁移，空间级配置从零开始
DROP TABLE `specs`;--> statement-breakpoint
ALTER TABLE `__new_specs` RENAME TO `specs`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
ALTER TABLE `workspaces` ADD `style_ref_asset_ids` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
-- 账号级风格参考图上移到空间：取该空间最新一套非空配置
UPDATE `workspaces` SET `style_ref_asset_ids` = COALESCE((
	SELECT a.`style_ref_asset_ids` FROM `accounts` a
	WHERE a.`workspace_id` = `workspaces`.`id`
		AND a.`style_ref_asset_ids` IS NOT NULL
		AND a.`style_ref_asset_ids` <> '[]'
	ORDER BY a.`updated_at` DESC
	LIMIT 1
), '[]');--> statement-breakpoint
-- 一个空间只保留一个期号序列：保留 next_no 最大的一条
DELETE FROM `series` WHERE `id` NOT IN (
	SELECT `id` FROM (
		SELECT `id`, ROW_NUMBER() OVER (PARTITION BY `workspace_id` ORDER BY `next_no` DESC, `created_at` DESC) AS rn
		FROM `series`
	) WHERE rn = 1
);
