-- The published body snapshot can be regenerated from source when absent.
ALTER TABLE content_stories
  ADD COLUMN public_html_body MEDIUMTEXT NULL;
