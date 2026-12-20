-- migrate:up
set local lock_timeout = '5s';
set local statement_timeout = '60s';
create extension if not exists vector;

-- migrate:down
-- squawk-ignore ban-drop-extension
drop extension if exists vector;
