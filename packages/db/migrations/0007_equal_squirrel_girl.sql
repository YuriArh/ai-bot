-- NOT VALID: every existing row has both new columns null, so it already passes; new and
-- updated rows are checked all the same. Validating would only scan for nothing.
ALTER TABLE "cards" ADD COLUMN "embedding" vector(1024);--> statement-breakpoint
ALTER TABLE "cards" ADD COLUMN "embedding_model" text;--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN "embedding" vector(1024);--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN "embedding_model" text;--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_embedding_check" CHECK (("cards"."embedding" is null) = ("cards"."embedding_model" is null)) NOT VALID;--> statement-breakpoint
ALTER TABLE "topics" ADD CONSTRAINT "topics_embedding_check" CHECK (("topics"."embedding" is null) = ("topics"."embedding_model" is null)) NOT VALID;
