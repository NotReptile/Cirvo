alter table channels
  add column thread_creator_id uuid references users(id) on delete set null,
  add constraint channels_thread_creator_kind check (thread_creator_id is null or kind = 'thread');

-- Only Cirvo's creation notice records who opened a legacy message thread.
-- The author of the parent message and the first person to reply can differ.
with known as (
  select c.id, (array_agg(m.author_user_id))[1] as creator
  from channels c
  join channels p on p.id = c.parent_channel_id and p.workspace_id = c.workspace_id
  join messages m on m.channel_id = c.id
  where c.kind = 'thread' and p.kind = 'text'
    and m.kind = 'system_channel_event'
    and m.body like 'Тред начат из сообщения: «%»'
  group by c.id
  having count(*) = 1
)
update channels c set thread_creator_id = known.creator from known where c.id = known.id;

create index channels_thread_creator_idx on channels(thread_creator_id)
  where thread_creator_id is not null;
