CREATE TABLE `import_ledger` (
	`legacy_path` text PRIMARY KEY NOT NULL,
	`sha256` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`account_id` text,
	`imported_at` text DEFAULT (datetime('now')) NOT NULL
);
