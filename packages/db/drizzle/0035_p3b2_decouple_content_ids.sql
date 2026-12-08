-- P3b-2：runtime_events / agent_runs / assets 解耦 content_id；works 拆分关联。
-- 旧值无法通过唯一显式桥接映射时保留在 provenance / usage / payload 或 legacy_content_links，不猜关联。
PRAGMA foreign_keys = OFF;--> statement-breakpoint
CREATE TABLE `__p3b2_runtime_events_new` (
  `id` text PRIMARY KEY NOT NULL,
  `workspace_id` text,
  `project_id` text,
  `work_id` text,
  `publication_id` text,
  `plugin_run_id` text,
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
  FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`project_id`) REFERENCES `content_projects`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`work_id`) REFERENCES `content_works`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`publication_id`) REFERENCES `work_publications`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`plugin_run_id`) REFERENCES `plugin_runs`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
INSERT INTO `__p3b2_runtime_events_new` (
  id, workspace_id, project_id, work_id, publication_id, plugin_run_id,
  actor_type, actor_id, from_stage, from_status, to_stage, to_status, event_type, reason, payload, created_at
)
SELECT e.id, cw.workspace_id, cp.id, cw.id, NULL, NULL,
  e.actor_type, e.actor_id, e.from_stage, e.from_status, e.to_stage, e.to_status, e.event_type, e.reason,
  CASE WHEN json_valid(e.payload) THEN json_set(e.payload, '$.legacyContentId', e.content_id)
       ELSE json_object('legacyRawPayload', e.payload, 'legacyContentId', e.content_id) END,
  e.created_at
FROM runtime_events e
LEFT JOIN content_works cw ON cw.id = (
  SELECT l.work_id FROM legacy_content_links l
  WHERE l.legacy_content_id = e.content_id AND l.work_id IS NOT NULL
  GROUP BY l.legacy_content_id HAVING COUNT(*) = 1
)
LEFT JOIN content_projects cp ON cp.id = cw.project_id AND cp.workspace_id = cw.workspace_id;--> statement-breakpoint
DROP TABLE `runtime_events`;--> statement-breakpoint
ALTER TABLE `__p3b2_runtime_events_new` RENAME TO `runtime_events`;--> statement-breakpoint
CREATE INDEX `runtime_events_workspace_idx` ON `runtime_events` (`workspace_id`);--> statement-breakpoint
CREATE INDEX `runtime_events_publication_idx` ON `runtime_events` (`publication_id`);--> statement-breakpoint
CREATE INDEX `runtime_events_plugin_run_idx` ON `runtime_events` (`plugin_run_id`);--> statement-breakpoint
CREATE TABLE `__p3b2_agent_runs_new` (
  `id` text PRIMARY KEY NOT NULL,
  `workspace_id` text,
  `project_id` text,
  `work_id` text,
  `plugin_run_id` text,
  `stage` text,
  `agent` text DEFAULT 'hello' NOT NULL,
  `model` text,
  `messages` text DEFAULT '[]' NOT NULL,
  `status` text DEFAULT 'running' NOT NULL,
  `usage` text DEFAULT '{}' NOT NULL,
  `cost` real DEFAULT 0 NOT NULL,
  `created_at` text DEFAULT (datetime('now')) NOT NULL,
  `updated_at` text DEFAULT (datetime('now')) NOT NULL,
  FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE set null,
  FOREIGN KEY (`project_id`) REFERENCES `content_projects`(`id`) ON UPDATE no action ON DELETE set null,
  FOREIGN KEY (`work_id`) REFERENCES `content_works`(`id`) ON UPDATE no action ON DELETE set null,
  FOREIGN KEY (`plugin_run_id`) REFERENCES `plugin_runs`(`id`) ON UPDATE no action ON DELETE set null
);--> statement-breakpoint
INSERT INTO `__p3b2_agent_runs_new` (
  id, workspace_id, project_id, work_id, plugin_run_id,
  stage, agent, model, messages, status, usage, cost, created_at, updated_at
)
SELECT r.id, cw.workspace_id, cp.id, cw.id, NULL,
  r.stage, r.agent, r.model, r.messages, r.status,
  CASE WHEN json_valid(r.usage) THEN json_set(r.usage, '$.legacyContentId', r.content_id)
       ELSE json_object('legacyRawUsage', r.usage, 'legacyContentId', r.content_id) END,
  r.cost, r.created_at, r.updated_at
FROM agent_runs r
LEFT JOIN content_works cw ON cw.id = (
  SELECT l.work_id FROM legacy_content_links l
  WHERE l.legacy_content_id = r.content_id AND l.work_id IS NOT NULL
  GROUP BY l.legacy_content_id HAVING COUNT(*) = 1
)
LEFT JOIN content_projects cp ON cp.id = cw.project_id AND cp.workspace_id = cw.workspace_id;--> statement-breakpoint
DROP TABLE `agent_runs`;--> statement-breakpoint
ALTER TABLE `__p3b2_agent_runs_new` RENAME TO `agent_runs`;--> statement-breakpoint
CREATE INDEX `agent_runs_workspace_idx` ON `agent_runs` (`workspace_id`);--> statement-breakpoint
CREATE TABLE `__p3b2_assets_new` (
  `id` text PRIMARY KEY NOT NULL,
  `workspace_id` text,
  `project_id` text,
  `work_id` text,
  `adaptation_id` text,
  `account_id` text,
  `kind` text NOT NULL,
  `path` text NOT NULL,
  `page` text,
  `sha256` text,
  `width` integer,
  `height` integer,
  `provenance` text DEFAULT '{}' NOT NULL,
  `ai_generated` integer DEFAULT false NOT NULL,
  `selected` integer DEFAULT false NOT NULL,
  `created_at` text DEFAULT (datetime('now')) NOT NULL,
  `updated_at` text DEFAULT (datetime('now')) NOT NULL,
  FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE set null,
  FOREIGN KEY (`project_id`) REFERENCES `content_projects`(`id`) ON UPDATE no action ON DELETE set null,
  FOREIGN KEY (`work_id`) REFERENCES `content_works`(`id`) ON UPDATE no action ON DELETE set null,
  FOREIGN KEY (`adaptation_id`) REFERENCES `platform_adaptations`(`id`) ON UPDATE no action ON DELETE set null,
  FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `__p3b2_assets_new` (
  id, workspace_id, project_id, work_id, adaptation_id, account_id,
  kind, path, page, sha256, width, height, provenance, ai_generated, selected, created_at, updated_at
)
SELECT a.id, COALESCE(cw.workspace_id, w.id), cp.id, cw.id, NULL, a.account_id,
  a.kind, a.path, a.page, a.sha256, a.width, a.height,
  CASE WHEN json_valid(a.provenance) THEN json_set(a.provenance, '$.legacyContentId', a.content_id)
       ELSE json_object('legacyRawProvenance', a.provenance, 'legacyContentId', a.content_id) END,
  a.ai_generated, a.selected, a.created_at, a.updated_at
FROM assets a
LEFT JOIN accounts ac ON ac.id = a.account_id
LEFT JOIN workspaces w ON w.id = ac.workspace_id
LEFT JOIN content_works cw ON cw.id = (
  SELECT l.work_id FROM legacy_content_links l
  WHERE l.legacy_content_id = a.content_id AND l.work_id IS NOT NULL
  GROUP BY l.legacy_content_id HAVING COUNT(*) = 1
)
LEFT JOIN content_projects cp ON cp.id = cw.project_id AND cp.workspace_id = cw.workspace_id;--> statement-breakpoint
DROP TABLE `assets`;--> statement-breakpoint
ALTER TABLE `__p3b2_assets_new` RENAME TO `assets`;--> statement-breakpoint
CREATE INDEX `assets_workspace_idx` ON `assets` (`workspace_id`);--> statement-breakpoint
CREATE INDEX `assets_work_idx` ON `assets` (`work_id`);--> statement-breakpoint
CREATE INDEX `assets_adaptation_idx` ON `assets` (`adaptation_id`);--> statement-breakpoint
-- works 无需重建：原生 ADD/DROP COLUMN 避免 DROP TABLE 触发 work_media 级联删除。
ALTER TABLE `works` ADD COLUMN `linked_publication_id` text REFERENCES `work_publications`(`id`) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `works` ADD COLUMN `linked_adaptation_id` text REFERENCES `platform_adaptations`(`id`) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `works` ADD COLUMN `link_method` text;--> statement-breakpoint
UPDATE `works` SET `linked_publication_id` = (
  SELECT p2.id FROM work_publications p2
  JOIN legacy_content_links l ON l.work_id = p2.work_id
  WHERE l.legacy_content_id = works.linked_content_id
    AND p2.workspace_id = works.workspace_id AND p2.account_id = works.account_id AND p2.platform = works.platform
  GROUP BY l.legacy_content_id HAVING COUNT(*) = 1
) WHERE linked_content_id IS NOT NULL;--> statement-breakpoint
UPDATE `works` SET `linked_adaptation_id` = (
  SELECT a2.id FROM platform_adaptations a2
  JOIN legacy_content_links l ON l.work_id = a2.work_id
  WHERE l.legacy_content_id = works.linked_content_id
    AND a2.workspace_id = works.workspace_id AND a2.platform = works.platform
    AND (a2.account_id IS NULL OR a2.account_id = works.account_id)
  GROUP BY l.legacy_content_id HAVING COUNT(*) = 1
) WHERE linked_content_id IS NOT NULL;--> statement-breakpoint
UPDATE `works` SET `link_method` = 'manual'
WHERE linked_publication_id IS NOT NULL OR linked_adaptation_id IS NOT NULL;--> statement-breakpoint
-- 未可靠回填的旧关联保留为 unresolved；已桥接的不重复归档。
INSERT INTO legacy_content_links (id, legacy_content_id, project_id, work_id, match_method, evidence)
SELECT 'p3b2_work_archive_' || w.id, w.linked_content_id, NULL, NULL, 'unresolved',
  json_object('source', 'works.linked_content_id', 'workId', w.id, 'migration', '0035')
FROM works w
WHERE w.linked_content_id IS NOT NULL AND w.linked_publication_id IS NULL AND w.linked_adaptation_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM legacy_content_links l WHERE l.legacy_content_id = w.linked_content_id);--> statement-breakpoint
ALTER TABLE `works` DROP COLUMN `linked_content_id`;--> statement-breakpoint
PRAGMA foreign_keys = ON;
