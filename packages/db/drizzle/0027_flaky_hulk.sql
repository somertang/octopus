-- topics 增加 workspace_id：未分配账号的选题也要按工作空间隔离
-- 注意：本迁移只做 ADD COLUMN + 回填，不重建 specs/series/ip_characters
-- （0026 为手工校准迁移，drizzle 生成的对比会误判这三张表需要重建）
ALTER TABLE `topics` ADD `workspace_id` text REFERENCES workspaces(id);--> statement-breakpoint
UPDATE `topics` SET `workspace_id` = (
  SELECT `workspace_id` FROM `accounts` WHERE `accounts`.`id` = `topics`.`account_id`
) WHERE `account_id` IS NOT NULL AND `workspace_id` IS NULL;--> statement-breakpoint
UPDATE `topics` SET `workspace_id` = (
  SELECT `id` FROM `workspaces` ORDER BY `sort_order` LIMIT 1
) WHERE `workspace_id` IS NULL;
