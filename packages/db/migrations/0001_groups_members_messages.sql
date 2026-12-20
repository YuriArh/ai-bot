CREATE TABLE "groups" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "groups_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"tg_chat_id" bigint NOT NULL,
	"previous_tg_chat_id" bigint,
	"title" text NOT NULL,
	"type" text NOT NULL,
	"is_forum" boolean DEFAULT false NOT NULL,
	"added_by_tg_user_id" bigint NOT NULL,
	"status" text NOT NULL,
	"joined_at" timestamp with time zone NOT NULL,
	"removed_at" timestamp with time zone,
	"welcomed_at" timestamp with time zone,
	"last_message_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "groups_tg_chat_id_unique" UNIQUE("tg_chat_id"),
	CONSTRAINT "groups_type_check" CHECK ("groups"."type" in ('group', 'supergroup')),
	CONSTRAINT "groups_status_check" CHECK ("groups"."status" in ('active', 'removed')),
	CONSTRAINT "groups_removed_at_check" CHECK (("groups"."status" = 'removed') = ("groups"."removed_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "members" (
	"group_id" bigint NOT NULL,
	"tg_user_id" bigint NOT NULL,
	"first_name" text NOT NULL,
	"last_name" text,
	"username" text,
	"is_bot" boolean NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "members_group_id_tg_user_id_pk" PRIMARY KEY("group_id","tg_user_id")
);
--> statement-breakpoint
CREATE TABLE "messages" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "messages_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"group_id" bigint NOT NULL,
	"tg_chat_id" bigint NOT NULL,
	"msg_id" bigint NOT NULL,
	"tg_user_id" bigint,
	"sender_chat_id" bigint,
	"sender_chat_title" text,
	"sent_at" timestamp with time zone NOT NULL,
	"edited_at" timestamp with time zone,
	"text" text NOT NULL,
	"reply_to_msg_id" bigint,
	"thread_id" bigint,
	"is_topic_message" boolean DEFAULT false NOT NULL,
	"is_automatic_forward" boolean DEFAULT false NOT NULL,
	"tsv" "tsvector" GENERATED ALWAYS AS (to_tsvector('russian', text)) STORED NOT NULL,
	CONSTRAINT "messages_author_check" CHECK (("messages"."tg_user_id" is null) <> ("messages"."sender_chat_id" is null))
);
--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "groups_removed_at_idx" ON "groups" USING btree ("removed_at") WHERE "groups"."status" = 'removed';--> statement-breakpoint
CREATE UNIQUE INDEX "messages_group_chat_msg_key" ON "messages" USING btree ("group_id","tg_chat_id","msg_id");--> statement-breakpoint
CREATE INDEX "messages_group_sent_at_idx" ON "messages" USING btree ("group_id","sent_at");--> statement-breakpoint
CREATE INDEX "messages_tsv_idx" ON "messages" USING gin ("tsv");