CREATE TABLE "questions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "questions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"group_id" bigint NOT NULL,
	"tg_user_id" bigint NOT NULL,
	"tg_chat_id" bigint NOT NULL,
	"msg_id" bigint NOT NULL,
	"text" text NOT NULL,
	"status" text NOT NULL,
	"answer" text,
	"error" text,
	"created_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "questions_status_check" CHECK ("questions"."status" in ('waiting', 'running', 'sending', 'done', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "questions" ADD CONSTRAINT "questions_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "questions_group_chat_msg_key" ON "questions" USING btree ("group_id","tg_chat_id","msg_id");--> statement-breakpoint
CREATE INDEX "questions_group_created_idx" ON "questions" USING btree ("group_id","created_at");--> statement-breakpoint
CREATE INDEX "questions_unfinished_idx" ON "questions" USING btree ("status") WHERE "questions"."status" in ('waiting', 'running', 'sending');