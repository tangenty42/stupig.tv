export interface SessionRecord {
  id: number
  is_logged_out: boolean
  is_expired: boolean
  is_online: boolean
  login_at: string
  last_seen_at: string
  ip: string | null
  device: string
  is_current: boolean
}

export interface SessionOverview {
  records: SessionRecord[]
  legacy_observation?: true
}
