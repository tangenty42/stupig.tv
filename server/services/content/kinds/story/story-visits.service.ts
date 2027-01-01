import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import { db } from '@server/lib/db'
import { epoch } from '../../../policy-epochs'

const live = epoch('story_visits')

interface StoryVisitorRow extends RowDataPacket {
  total: number
  sharing: number | null
  user_id: number | null
  username: string | null
  avatar_file: string | null
  avatar_version: string | null
  is_verified: number | null
  last_viewed_at: Date | null
}

export async function get_story_visitors(story_id: number, viewer_id: number | null) {
  // Check both readers' consent in the same snapshot and exclude the viewer.
  const [rows] = await db.execute<StoryVisitorRow[]>(`
    SELECT v.total, viewer.visits AS sharing,
      u.id AS user_id, u.username, u.avatar_file, u.avatar_version, u.is_verified, latest.last_viewed_at
    FROM content_story_views v
    LEFT JOIN account_social_privacy viewer ON viewer.user_id = ? AND (viewer.visits=0 OR viewer.visits_epoch=${live})
    LEFT JOIN content_story_readers latest ON latest.story_id = v.story_id AND latest.user_id = (
      SELECT r.user_id FROM content_story_readers r
      JOIN account_social_privacy consent ON consent.user_id = r.user_id AND consent.visits = 1 AND consent.visits_epoch=${live} AND r.visits_epoch=consent.visits_epoch
      WHERE viewer.visits = 1 AND r.story_id = v.story_id AND r.user_id <> viewer.user_id
      ORDER BY r.last_viewed_at DESC, r.user_id DESC LIMIT 1
    )
    LEFT JOIN users u ON u.id = latest.user_id
    WHERE v.story_id = ?`, [viewer_id, story_id])
  const row = rows[0]
  const sharing = row?.sharing == null ? null : Boolean(row.sharing)
  return {
    total: Number(row?.total ?? 0),
    sharing,
    latest_user: sharing && row?.user_id != null && row.username != null && row.last_viewed_at
      ? {
          id: row.user_id,
          username: row.username,
          avatar_file: row.avatar_file,
          avatar_version: row.avatar_version,
          is_verified: Boolean(row.is_verified),
          last_viewed_at: row.last_viewed_at.toISOString(),
        }
      : null,
  }
}

interface VisitGrant extends RowDataPacket {
  visited_at: string
  granted_at: string
  visits_epoch: number
}

async function visit_grant(viewer_id: number) {
  // Take a nonlocking snapshot before the counter can wait. Preserve MySQL's
  // microseconds so a withdrawal and new grant in the same millisecond differ.
  const [[grant]] = await db.execute<VisitGrant[]>(`
    SELECT CAST(UTC_TIMESTAMP(6) AS CHAR) AS visited_at,
      CAST(p.visits_changed_at AS CHAR) AS granted_at, p.visits_epoch
    FROM account_social_privacy p
    WHERE p.user_id = ? AND p.visits = 1 AND p.visits_epoch=${live}
      AND p.visits_changed_at <= UTC_TIMESTAMP(6)`, [viewer_id])
  return grant
}

export async function record_story_visit(story_id: number, viewer_id: number | null) {
  const grant = viewer_id === null ? undefined : await visit_grant(viewer_id)
  const [views] = await db.execute<ResultSetHeader>(`
    INSERT INTO content_story_views (story_id, total)
    SELECT id, 1 FROM content_stories WHERE id = ?
    ON DUPLICATE KEY UPDATE total = total + 1`, [story_id])
  if (grant && views.affectedRows) {
    // The same grant must still be live. Lock it through the upsert so a
    // concurrent withdrawal either prevents this write or removes it afterwards.
    await db.execute(`
      INSERT INTO content_story_readers (story_id, user_id, last_viewed_at, visits_epoch)
      SELECT ?, p.user_id, ?, p.visits_epoch
        FROM account_social_privacy p
        WHERE p.user_id = ? AND p.visits = 1 AND p.visits_epoch=${live}
          AND p.visits_epoch = ? AND p.visits_changed_at = ?
        FOR SHARE
      ON DUPLICATE KEY UPDATE visits_epoch=p.visits_epoch,
        last_viewed_at = GREATEST(last_viewed_at, CAST(? AS DATETIME(6)))`,
    [story_id, grant.visited_at, viewer_id, grant.visits_epoch, grant.granted_at, grant.visited_at])
  }
  return get_story_visitors(story_id, viewer_id)
}
