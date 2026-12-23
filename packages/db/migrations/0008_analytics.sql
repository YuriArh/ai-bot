-- The `sql` tool of the answering agent (D52, ADR-0015), written by hand: drizzle-kit generates
-- neither roles nor grants. The model's query runs as ai_chat_analytics, which can read only the
-- views below; each view shows the rows of the group set by `SET LOCAL app.group_id` and nothing
-- when it is not set. security_barrier keeps the model's functions from seeing filtered-out rows.
--
-- Roles belong to the whole server, not one database, so the role is created once; it has no
-- password here: it is set outside the migrations (the owner's environment, the test setup).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ai_chat_analytics') THEN
    CREATE ROLE ai_chat_analytics LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
EXCEPTION
  -- Another database's migration created it at the same moment: the role exists, as wanted.
  WHEN duplicate_object OR unique_violation THEN NULL;
END
$$;--> statement-breakpoint
CREATE SCHEMA analytics;--> statement-breakpoint
CREATE VIEW analytics.messages WITH (security_barrier) AS
  SELECT m.id, m.tg_user_id AS author_id,
    coalesce(nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''), m.sender_chat_title)
      AS author_name,
    m.sent_at, m.edited_at, m.text, m.thread_id, mt.topic_id
  FROM public.messages m
  LEFT JOIN public.message_topics mt ON mt.message_id = m.id
  LEFT JOIN public.members p ON p.group_id = m.group_id AND p.tg_user_id = m.tg_user_id
  WHERE m.group_id = nullif(current_setting('app.group_id', true), '')::bigint;--> statement-breakpoint
CREATE VIEW analytics.members WITH (security_barrier) AS
  SELECT tg_user_id AS id, first_name, last_name, username, is_bot, last_seen_at
  FROM public.members
  WHERE group_id = nullif(current_setting('app.group_id', true), '')::bigint;--> statement-breakpoint
CREATE VIEW analytics.sections WITH (security_barrier) AS
  SELECT id, name
  FROM public.sections
  WHERE group_id = nullif(current_setting('app.group_id', true), '')::bigint;--> statement-breakpoint
CREATE VIEW analytics.topics WITH (security_barrier) AS
  SELECT id, section_id, title, summary, entities, last_message_at
  FROM public.topics
  WHERE group_id = nullif(current_setting('app.group_id', true), '')::bigint;--> statement-breakpoint
CREATE VIEW analytics.cards WITH (security_barrier) AS
  SELECT id, topic_id, type, summary, people, msg_ids AS message_ids, due, task_status, sharpness,
    replaced_by, created_at
  FROM public.cards
  WHERE group_id = nullif(current_setting('app.group_id', true), '')::bigint;--> statement-breakpoint
GRANT USAGE ON SCHEMA analytics TO ai_chat_analytics;--> statement-breakpoint
GRANT SELECT ON ALL TABLES IN SCHEMA analytics TO ai_chat_analytics;--> statement-breakpoint
-- set_config() inside the model's own SELECT would switch the group (checked on Postgres 17,
-- ADR-0015); SET LOCAL by the server is a command, not a call, and stays allowed.
REVOKE EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) TO CURRENT_USER;
