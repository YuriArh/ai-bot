-- edit_received_at was added by 0003 two commits earlier, never read by any code and never deployed;
-- edit_version (0005) replaces it. No client can depend on it.
-- squawk-ignore ban-drop-column
ALTER TABLE "messages" DROP COLUMN "edit_received_at";