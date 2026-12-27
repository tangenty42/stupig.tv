-- The two active unique keys reserve a parent/name pair and a replacement source.
-- This generated path lost its only index when those reservations were introduced.
ALTER TABLE content_transfer_sessions DROP COLUMN reserved_path;
