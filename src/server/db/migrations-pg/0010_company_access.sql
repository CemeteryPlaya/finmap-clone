CREATE TABLE "company_access" (
	"user_id" bigint NOT NULL,
	"company_id" bigint NOT NULL,
	CONSTRAINT "company_access_user_id_company_id_pk" PRIMARY KEY("user_id","company_id")
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "is_admin" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "company_access" ADD CONSTRAINT "company_access_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "company_access" ADD CONSTRAINT "company_access_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "company_access_company_idx" ON "company_access" USING btree ("company_id");--> statement-breakpoint
-- администратор — первый активный пользователь (нет активных — первый); остальным остаются все компании
UPDATE "users" SET "is_admin" = true WHERE "id" = COALESCE((SELECT MIN("id") FROM "users" WHERE "disabled_at" IS NULL), (SELECT MIN("id") FROM "users"));--> statement-breakpoint
INSERT INTO "company_access" ("user_id", "company_id") SELECT u."id", c."id" FROM "users" u CROSS JOIN "companies" c WHERE u."is_admin" = false;
