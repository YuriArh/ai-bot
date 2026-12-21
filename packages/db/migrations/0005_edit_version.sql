ALTER TABLE "message_topics" ADD COLUMN "read_version" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "edit_version" bigint DEFAULT 0 NOT NULL;