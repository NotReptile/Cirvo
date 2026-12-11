ALTER TABLE channels
  ADD COLUMN voice_join_sound text CHECK (kind = 'voice' AND voice_join_sound IN ('rise', 'fall', 'bell', 'tap', 'off') OR voice_join_sound IS NULL),
  ADD COLUMN voice_leave_sound text CHECK (kind = 'voice' AND voice_leave_sound IN ('rise', 'fall', 'bell', 'tap', 'off') OR voice_leave_sound IS NULL);
