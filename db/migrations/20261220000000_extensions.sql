-- migrate:up
create extension if not exists vector;

-- migrate:down
drop extension if exists vector;
