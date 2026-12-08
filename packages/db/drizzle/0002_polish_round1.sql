ALTER TABLE `assets` ADD `page` text;--> statement-breakpoint
ALTER TABLE `artifacts` ADD `status` text DEFAULT 'draft' NOT NULL;--> statement-breakpoint
UPDATE `artifacts` SET `status` = 'confirmed' WHERE `confirmed_at` IS NOT NULL;--> statement-breakpoint
ALTER TABLE `qc_reports` ADD `override_reason` text;--> statement-breakpoint
ALTER TABLE `accounts` ADD `style_ref_asset_ids` text DEFAULT '[]' NOT NULL;
