alter table users add column presence_expires_at timestamptz;
create index users_presence_expiry_idx on users (presence_expires_at) where presence_expires_at is not null;
