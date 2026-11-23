CREATE TABLE `company_access` (
	`user_id` integer NOT NULL,
	`company_id` integer NOT NULL,
	PRIMARY KEY(`user_id`, `company_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `company_access_company_idx` ON `company_access` (`company_id`);--> statement-breakpoint
ALTER TABLE `users` ADD `is_admin` integer DEFAULT false NOT NULL;--> statement-breakpoint
-- администратор — первый активный пользователь (нет активных — первый); остальным остаются все компании
UPDATE `users` SET `is_admin` = 1 WHERE `id` = COALESCE((SELECT MIN(`id`) FROM `users` WHERE `disabled_at` IS NULL), (SELECT MIN(`id`) FROM `users`));--> statement-breakpoint
INSERT INTO `company_access` (`user_id`, `company_id`) SELECT u.`id`, c.`id` FROM `users` u CROSS JOIN `companies` c WHERE u.`is_admin` = 0;
