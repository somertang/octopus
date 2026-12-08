CREATE TABLE `task_leases` (
	`id` text PRIMARY KEY NOT NULL,
	`task_key` text NOT NULL,
	`idempotency_key` text,
	`owner` text NOT NULL,
	`lease_expires_at` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_poll_at` text,
	`retry_not_before_at` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX `task_leases_task_key_idx` ON `task_leases` (`task_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `task_leases_idempotency_key_idx` ON `task_leases` (`idempotency_key`);
