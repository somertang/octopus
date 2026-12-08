ALTER TABLE `ip_characters` ADD `role_tag` text;--> statement-breakpoint
ALTER TABLE `ip_characters` ADD `sort_order` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `specs` ADD `title` text;--> statement-breakpoint
ALTER TABLE `specs` ADD `spec_group` text;--> statement-breakpoint
ALTER TABLE `specs` ADD `archived` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `specs` ADD `sort_order` integer DEFAULT 0 NOT NULL;