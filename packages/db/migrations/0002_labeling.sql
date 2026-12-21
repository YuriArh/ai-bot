CREATE TABLE "cards" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "cards_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"group_id" bigint NOT NULL,
	"topic_id" bigint NOT NULL,
	"chunk_id" bigint NOT NULL,
	"type" text NOT NULL,
	"summary" text NOT NULL,
	"people" bigint[] NOT NULL,
	"msg_ids" bigint[] NOT NULL,
	"due" date,
	"task_status" text,
	"closed_by_chunk_id" bigint,
	"sharpness" bigint,
	"replaced_by" bigint,
	"model" text NOT NULL,
	"prompt_version" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"tsv" "tsvector" GENERATED ALWAYS AS (to_tsvector('russian', summary)) STORED NOT NULL,
	CONSTRAINT "cards_type_check" CHECK ("cards"."type" in ('decision', 'task', 'dispute', 'fact', 'open_question')),
	CONSTRAINT "cards_task_check" CHECK (("cards"."type" = 'task') = ("cards"."task_status" is not null)),
	CONSTRAINT "cards_due_check" CHECK ("cards"."due" is null or "cards"."type" = 'task'),
	CONSTRAINT "cards_sharpness_check" CHECK ("cards"."sharpness" is null or ("cards"."type" = 'dispute' and "cards"."sharpness" between 1 and 3)),
	CONSTRAINT "cards_msg_ids_check" CHECK (cardinality("cards"."msg_ids") > 0)
);
--> statement-breakpoint
CREATE TABLE "chunks" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "chunks_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"group_id" bigint NOT NULL,
	"status" text NOT NULL,
	"lease" text,
	"lease_until" timestamp with time zone,
	"claimed_at" timestamp with time zone NOT NULL,
	"labeled_at" timestamp with time zone,
	"attempts" bigint DEFAULT 0 NOT NULL,
	"retry_at" timestamp with time zone,
	"error" text,
	CONSTRAINT "chunks_status_check" CHECK ("chunks"."status" in ('running', 'done', 'failed')),
	CONSTRAINT "chunks_running_check" CHECK (("chunks"."status" = 'running') = ("chunks"."lease" is not null and "chunks"."lease_until" is not null))
);
--> statement-breakpoint
CREATE TABLE "message_topics" (
	"message_id" bigint PRIMARY KEY NOT NULL,
	"group_id" bigint NOT NULL,
	"chunk_id" bigint NOT NULL,
	"topic_id" bigint
);
--> statement-breakpoint
CREATE TABLE "sections" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sections_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"group_id" bigint NOT NULL,
	"name" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "topics" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "topics_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"group_id" bigint NOT NULL,
	"section_id" bigint NOT NULL,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"entities" text[] NOT NULL,
	"last_message_at" timestamp with time zone NOT NULL,
	"model" text NOT NULL,
	"prompt_version" text NOT NULL,
	"tsv" "tsvector" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "usage" (
	"group_id" bigint NOT NULL,
	"day" date NOT NULL,
	"input_tokens" bigint DEFAULT 0 NOT NULL,
	"output_tokens" bigint DEFAULT 0 NOT NULL,
	"cached_tokens" bigint DEFAULT 0 NOT NULL,
	"cost_usd" double precision DEFAULT 0 NOT NULL,
	"calls" bigint DEFAULT 0 NOT NULL,
	"labeled_messages" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "usage_group_id_day_pk" PRIMARY KEY("group_id","day")
);
--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_topic_id_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_chunk_id_chunks_id_fk" FOREIGN KEY ("chunk_id") REFERENCES "public"."chunks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_closed_by_chunk_id_chunks_id_fk" FOREIGN KEY ("closed_by_chunk_id") REFERENCES "public"."chunks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_replaced_by_cards_id_fk" FOREIGN KEY ("replaced_by") REFERENCES "public"."cards"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chunks" ADD CONSTRAINT "chunks_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_topics" ADD CONSTRAINT "message_topics_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_topics" ADD CONSTRAINT "message_topics_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_topics" ADD CONSTRAINT "message_topics_chunk_id_chunks_id_fk" FOREIGN KEY ("chunk_id") REFERENCES "public"."chunks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_topics" ADD CONSTRAINT "message_topics_topic_id_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sections" ADD CONSTRAINT "sections_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "topics" ADD CONSTRAINT "topics_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "topics" ADD CONSTRAINT "topics_section_id_sections_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."sections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage" ADD CONSTRAINT "usage_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cards_group_type_idx" ON "cards" USING btree ("group_id","type","created_at");--> statement-breakpoint
CREATE INDEX "cards_topic_idx" ON "cards" USING btree ("topic_id");--> statement-breakpoint
CREATE INDEX "cards_chunk_idx" ON "cards" USING btree ("chunk_id");--> statement-breakpoint
CREATE INDEX "cards_tsv_idx" ON "cards" USING gin ("tsv");--> statement-breakpoint
CREATE UNIQUE INDEX "chunks_one_running_per_group" ON "chunks" USING btree ("group_id") WHERE "chunks"."status" = 'running';--> statement-breakpoint
CREATE INDEX "chunks_group_status_idx" ON "chunks" USING btree ("group_id","status");--> statement-breakpoint
CREATE INDEX "message_topics_group_chunk_idx" ON "message_topics" USING btree ("group_id","chunk_id");--> statement-breakpoint
CREATE INDEX "message_topics_topic_idx" ON "message_topics" USING btree ("topic_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sections_group_name_key" ON "sections" USING btree ("group_id","name");--> statement-breakpoint
CREATE INDEX "topics_group_last_message_idx" ON "topics" USING btree ("group_id","last_message_at");--> statement-breakpoint
CREATE INDEX "topics_tsv_idx" ON "topics" USING gin ("tsv");