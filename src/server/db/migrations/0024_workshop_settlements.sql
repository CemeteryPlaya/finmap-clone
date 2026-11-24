CREATE TABLE `workshop_batch_lines` (
	`batch_id` integer NOT NULL,
	`item_id` integer NOT NULL,
	`qty` integer NOT NULL,
	`cost` integer NOT NULL,
	`position` integer NOT NULL,
	PRIMARY KEY(`batch_id`, `item_id`),
	FOREIGN KEY (`batch_id`) REFERENCES `workshop_batches`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `stock_items`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `workshop_batch_lines_item_idx` ON `workshop_batch_lines` (`item_id`);--> statement-breakpoint
CREATE TABLE `workshop_output_entries` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`shift_id` integer NOT NULL,
	`product_id` integer NOT NULL,
	`batch_id` integer,
	`packs` integer NOT NULL,
	`at` text NOT NULL,
	`created_by` integer NOT NULL,
	FOREIGN KEY (`shift_id`) REFERENCES `workshop_shifts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `workshop_products`(`item_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`batch_id`) REFERENCES `workshop_batches`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `workshop_output_entries_shift_idx` ON `workshop_output_entries` (`shift_id`);--> statement-breakpoint
CREATE INDEX `workshop_output_entries_batch_idx` ON `workshop_output_entries` (`batch_id`);--> statement-breakpoint
CREATE INDEX `workshop_output_entries_product_idx` ON `workshop_output_entries` (`product_id`);--> statement-breakpoint
CREATE TABLE `workshop_payment_shifts` (
	`payment_id` integer NOT NULL,
	`shift_id` integer NOT NULL,
	PRIMARY KEY(`payment_id`, `shift_id`),
	FOREIGN KEY (`payment_id`) REFERENCES `workshop_payments`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`shift_id`) REFERENCES `workshop_shifts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `workshop_payment_shifts_shift_idx` ON `workshop_payment_shifts` (`shift_id`);--> statement-breakpoint
CREATE TABLE `workshop_payments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`kind` text NOT NULL,
	`operation_id` integer,
	`method` text,
	`who` text,
	`move_id` integer,
	`date` text,
	`amount` integer,
	`comment` text,
	`removed_at` text,
	`created_by` integer NOT NULL,
	`created_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`operation_id`) REFERENCES `operations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`move_id`) REFERENCES `workshop_moves`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `workshop_payments_project_idx` ON `workshop_payments` (`project_id`);--> statement-breakpoint
CREATE INDEX `workshop_payments_operation_idx` ON `workshop_payments` (`operation_id`);--> statement-breakpoint
CREATE INDEX `workshop_payments_move_idx` ON `workshop_payments` (`move_id`);--> statement-breakpoint
ALTER TABLE `workshop_shifts` ADD `wage` integer;
--> statement-breakpoint
INSERT INTO workshop_batch_lines (batch_id, item_id, qty, cost, position)
SELECT b.id, l.item_id, l.qty,
       COALESCE((SELECT (2 * l.qty * p.amount + p.qty) / (2 * p.qty)
                   FROM stock_doc_lines p JOIN stock_docs d ON d.id = p.doc_id
                  WHERE d.company_id = bd.company_id AND d.type = 'receipt' AND d.status = 'posted' AND d.deleted_at IS NULL
                    AND d.source <> 'workshop' AND d.at <= b.at AND p.amount IS NOT NULL AND p.qty > 0 AND p.item_id = l.item_id
                  ORDER BY d.at DESC, d.id DESC, p.position DESC LIMIT 1), 0),
       l.position
  FROM workshop_batches b JOIN stock_docs bd ON bd.id = b.doc_id JOIN stock_doc_lines l ON l.doc_id = b.doc_id;
--> statement-breakpoint
INSERT INTO workshop_output_entries (shift_id, product_id, batch_id, packs, at, created_by)
SELECT o.shift_id, o.product_id, NULL, o.packs, COALESCE(s.closed_at, s.opened_at), s.opened_by
  FROM workshop_outputs o JOIN workshop_shifts s ON s.id = o.shift_id ORDER BY o.shift_id, o.product_id;
--> statement-breakpoint
UPDATE workshop_shifts SET wage = (SELECT SUM(o.wage) FROM workshop_outputs o WHERE o.shift_id = workshop_shifts.id) WHERE closed_at IS NOT NULL;
--> statement-breakpoint
INSERT INTO workshop_payments (project_id, kind, operation_id, method, who, move_id, removed_at, created_by, created_at)
SELECT s.project_id, 'payment', p.operation_id, p.payment, m.who, p.move_id, CASE WHEN p.superseded THEN o.updated_at ELSE NULL END, o.created_by, o.created_at
  FROM workshop_postings p JOIN workshop_shifts s ON s.id = p.shift_id JOIN operations o ON o.id = p.operation_id LEFT JOIN workshop_moves m ON m.id = p.move_id
 ORDER BY p.operation_id;
--> statement-breakpoint
INSERT INTO workshop_payment_shifts (payment_id, shift_id)
SELECT w.id, p.shift_id FROM workshop_payments w JOIN workshop_postings p ON p.operation_id = w.operation_id;
--> statement-breakpoint
UPDATE workshop_moves SET payment = 'later' WHERE payment IN ('kaspi', 'cash');
