CREATE TABLE `catalog_models` (
	`key` text PRIMARY KEY NOT NULL,
	`gateway_id` text NOT NULL,
	`model_id` text NOT NULL,
	`provider` text NOT NULL,
	`display_name` text,
	`category` text NOT NULL,
	`modalities` text DEFAULT '[]' NOT NULL,
	`reasoning_levels` text DEFAULT '[]' NOT NULL,
	`supports_image_input` integer DEFAULT false NOT NULL,
	`supports_tools` integer DEFAULT false NOT NULL,
	`discovered` integer DEFAULT true NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`gateway_id`) REFERENCES `model_gateways`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `model_category_defaults` (
	`category` text PRIMARY KEY NOT NULL,
	`gateway_id` text,
	`model_key` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`gateway_id`) REFERENCES `model_gateways`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `model_gateways` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`base_url` text NOT NULL,
	`api_key` text DEFAULT '' NOT NULL,
	`protocol` text DEFAULT 'openai' NOT NULL,
	`request_protocol` text DEFAULT 'chat_completions' NOT NULL,
	`note` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL
);
