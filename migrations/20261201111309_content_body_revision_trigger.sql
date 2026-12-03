-- Compare stored bytes so case, accents, and trailing whitespace count as changes.
CREATE TRIGGER content_stories_body_revision_before_update
BEFORE UPDATE ON content_stories
FOR EACH ROW
SET NEW.body_revision = OLD.body_revision + IF(
  CAST(NEW.markdown AS BINARY) <=> CAST(OLD.markdown AS BINARY),
  0,
  1
);
