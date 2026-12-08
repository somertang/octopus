ALTER TABLE `radar_items` ADD `project_id` text REFERENCES `content_projects`(`id`);
--> statement-breakpoint
ALTER TABLE `reference_items` ADD `launched_project_id` text REFERENCES `content_projects`(`id`);
