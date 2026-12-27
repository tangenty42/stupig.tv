import type { AuthUser } from '@server/types/auth'
import type { PolicyDecision } from '@shared/types/resource'
import type { RowDataPacket } from 'mysql2/promise'
import { db } from '@server/lib/db'
import { has_permission } from '@shared/permissions'
import { active, live_id, policy_entries } from '../policy-store'

const edition = `e.\`key\`, p.kind, v.metadata->>'$.title' title, v.version, (v.id=${live_id}) is_current`
const versions = `${policy_entries} JOIN content_versions v ON v.entry_id=e.id AND v.version IS NOT NULL
  JOIN policy_version_settings s ON s.version_id=v.id AND s.policy_id=p.id`

type Viewer = Pick<AuthUser, 'is_admin' | 'permissions'>
type DecisionRow = RowDataPacket & Omit<PolicyDecision, 'at' | 'is_current'> & { decided_at: Date, is_current: number }
const decisions = `SELECT ${edition}, CAST(d.id AS CHAR) id, d.decision, d.source, d.decided_at
  FROM ${versions} JOIN account_policy_decisions d ON d.policy_version_id=v.id AND d.policy_id=p.id
  WHERE ${active}`

function present({ key, kind, title, version, is_current, id, decision, source, decided_at }: DecisionRow): PolicyDecision {
  return { key, kind, title, version, is_current: Boolean(is_current), id, decision, source, at: decided_at.toISOString() }
}

function can_read_decisions(viewer: Viewer) {
  return has_permission(viewer, 'admin_access', 'full') && has_permission(viewer, 'policy_access', 'full')
}

export async function policy_decision(id: string, viewer: Viewer) {
  if (! can_read_decisions(viewer))
    return { type: 'forbidden' } as const
  // Read the signed edition, including when the current edition shares its confirmation epoch.
  const [[row]] = await db.execute<DecisionRow[]>(`${decisions} AND d.id=CAST(? AS UNSIGNED)`, [id])
  if (! row)
    return { type: 'missing' } as const
  return { type: 'policy_decision', data: present(row) } as const
}
