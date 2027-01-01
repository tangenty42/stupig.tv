-- Existing audit events have no reliable query or hit pairing.
ALTER TABLE action_access_audit
  ADD COLUMN query_from DATETIME(3) NULL,
  ADD COLUMN query_to DATETIME(3) NULL,
  ADD COLUMN search_query_id BIGINT UNSIGNED NULL,
  ADD CONSTRAINT audit_query_range CHECK (
    (query_from IS NULL AND query_to IS NULL)
    OR (access_type='search_query' AND query_from IS NOT NULL AND query_to IS NOT NULL AND query_from<query_to)
  ),
  ADD CONSTRAINT audit_search_hit CHECK (
    search_query_id IS NULL OR (access_type='search' AND search_query_id>0)
  );

-- Store only the visible fragments. The query and its hits can outlive them.
CREATE TABLE action_search_subjects (
  query_audit_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  uuid_hint CHAR(18) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at DATETIME(3) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  KEY by_expiry (expires_at,query_audit_id),
  CONSTRAINT audit_subject_query FOREIGN KEY (query_audit_id) REFERENCES action_access_audit(id) ON DELETE CASCADE,
  CONSTRAINT audit_subject_hint CHECK (REGEXP_LIKE(uuid_hint,'^[0-9a-f]{18}$','c')),
  CONSTRAINT audit_subject_lifetime CHECK (expires_at>created_at AND expires_at<=TIMESTAMPADD(HOUR,24,created_at))
) ENGINE=InnoDB;
