CREATE TABLE IF NOT EXISTS `workspaces` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`color` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`last_path` text DEFAULT '/today' NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `workspaces_slug_idx` ON `workspaces` (`slug`);
--> statement-breakpoint
ALTER TABLE `accounts` ADD COLUMN `workspace_id` text REFERENCES `workspaces`(`id`) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE `specs` ADD COLUMN `scope` text DEFAULT 'account' NOT NULL;
--> statement-breakpoint
INSERT OR IGNORE INTO `workspaces` (`id`, `slug`, `name`, `description`, `sort_order`, `last_path`)
SELECT 'ws_default', 'main', '主创作空间', '跨平台共享热点、参考库、选题池与创作规范', 0, '/today'
WHERE EXISTS (SELECT 1 FROM `accounts`);
--> statement-breakpoint
UPDATE `accounts` SET `workspace_id` = 'ws_default' WHERE `workspace_id` IS NULL;
--> statement-breakpoint
DELETE FROM `workspace_tabs` WHERE `kind` = 'custom';
