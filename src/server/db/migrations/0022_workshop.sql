CREATE TABLE `workshop_batches` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`shift_id` integer NOT NULL,
	`product_id` integer NOT NULL,
	`bases` integer NOT NULL,
	`at` text NOT NULL,
	`doc_id` integer NOT NULL,
	`materials` integer NOT NULL,
	`wage` integer NOT NULL,
	`missing_price` integer NOT NULL,
	FOREIGN KEY (`shift_id`) REFERENCES `workshop_shifts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `workshop_products`(`item_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`doc_id`) REFERENCES `stock_docs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `workshop_batches_shift_idx` ON `workshop_batches` (`shift_id`);--> statement-breakpoint
CREATE INDEX `workshop_batches_product_idx` ON `workshop_batches` (`product_id`);--> statement-breakpoint
CREATE TABLE `workshop_materials` (
	`item_id` integer PRIMARY KEY NOT NULL,
	FOREIGN KEY (`item_id`) REFERENCES `stock_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `workshop_moves` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`shift_id` integer NOT NULL,
	`kind` text NOT NULL,
	`at` text NOT NULL,
	`doc_id` integer,
	`who` text,
	`payment` text,
	`product_id` integer,
	`returned_qty` integer,
	`reason` text,
	`created_by` integer NOT NULL,
	FOREIGN KEY (`shift_id`) REFERENCES `workshop_shifts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`doc_id`) REFERENCES `stock_docs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `workshop_products`(`item_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `workshop_moves_shift_idx` ON `workshop_moves` (`shift_id`);--> statement-breakpoint
CREATE INDEX `workshop_moves_product_idx` ON `workshop_moves` (`product_id`);--> statement-breakpoint
CREATE TABLE `workshop_orders` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`date` text NOT NULL,
	`product_id` integer NOT NULL,
	`packs` integer NOT NULL,
	`who` text,
	`created_by` integer NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `workshop_products`(`item_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `workshop_orders_project_idx` ON `workshop_orders` (`project_id`,`date`);--> statement-breakpoint
CREATE INDEX `workshop_orders_product_idx` ON `workshop_orders` (`product_id`);--> statement-breakpoint
CREATE TABLE `workshop_outputs` (
	`shift_id` integer NOT NULL,
	`product_id` integer NOT NULL,
	`packs` integer NOT NULL,
	`price` integer,
	`materials` integer,
	`wage` integer,
	`overhead` integer,
	`tax` integer,
	PRIMARY KEY(`shift_id`, `product_id`),
	FOREIGN KEY (`shift_id`) REFERENCES `workshop_shifts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `workshop_products`(`item_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `workshop_outputs_product_idx` ON `workshop_outputs` (`product_id`);--> statement-breakpoint
CREATE TABLE `workshop_postings` (
	`operation_id` integer PRIMARY KEY NOT NULL,
	`shift_id` integer NOT NULL,
	`move_id` integer,
	`payment` text NOT NULL,
	FOREIGN KEY (`operation_id`) REFERENCES `operations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`shift_id`) REFERENCES `workshop_shifts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`move_id`) REFERENCES `workshop_moves`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `workshop_postings_shift_idx` ON `workshop_postings` (`shift_id`);--> statement-breakpoint
CREATE INDEX `workshop_postings_move_idx` ON `workshop_postings` (`move_id`);--> statement-breakpoint
CREATE TABLE `workshop_products` (
	`item_id` integer PRIMARY KEY NOT NULL,
	`project_id` integer NOT NULL,
	`pack_note` text,
	`base_label` text DEFAULT 'мешок' NOT NULL,
	`norm_qty` integer NOT NULL,
	`tolerance_bp` integer DEFAULT 0 NOT NULL,
	`wage` integer DEFAULT 0 NOT NULL,
	`overhead_kind` text DEFAULT 'amount' NOT NULL,
	`overhead_value` integer DEFAULT 0 NOT NULL,
	`target` text,
	`version` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`item_id`) REFERENCES `stock_items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `workshop_products_project_idx` ON `workshop_products` (`project_id`);--> statement-breakpoint
CREATE TABLE `workshop_recipe_lines` (
	`product_id` integer NOT NULL,
	`item_id` integer NOT NULL,
	`qty` integer NOT NULL,
	`position` integer NOT NULL,
	PRIMARY KEY(`product_id`, `item_id`),
	FOREIGN KEY (`product_id`) REFERENCES `workshop_products`(`item_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `stock_items`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `workshop_recipe_lines_item_idx` ON `workshop_recipe_lines` (`item_id`);--> statement-breakpoint
CREATE TABLE `workshop_settings` (
	`project_id` integer PRIMARY KEY NOT NULL,
	`kaspi_account_id` integer,
	`cash_account_id` integer,
	`income_category_id` integer,
	`buyer_id` integer,
	`tax_bp` integer DEFAULT 100 NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `workshop_shifts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`label_date` text NOT NULL,
	`opened_at` text NOT NULL,
	`opened_by` integer NOT NULL,
	`closed_at` text,
	`closed_by` integer,
	`output_doc_id` integer,
	`count_doc_id` integer,
	`version` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`opened_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`closed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`output_doc_id`) REFERENCES `stock_docs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`count_doc_id`) REFERENCES `stock_docs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `workshop_shifts_project_idx` ON `workshop_shifts` (`project_id`,`label_date`);