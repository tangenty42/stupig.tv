// Sync resource types shared between client and server. A resource string is
// `<type>:<id>`; use sync_resource() to build it so the type stays constrained.

export type SyncResourceType = 'policies' | 'profile' | 'profile_sessions' | 'auth_user' | 'otp_cooldown' | 'otp_cooldown_by_identity' | 'content_stories' | 'content_story' | 'content_attachments' | 'content_upload_session' | 'content_uploads' | 'content_draft' | 'content_drafts'

export function sync_resource(type: SyncResourceType, id: string | number) {
  return `${type}:${id}`
}

export const policy_directory_resource = sync_resource('policies', 'all')
export const draft_resource_types = ['content_draft', 'content_drafts'] as const satisfies readonly SyncResourceType[]

export function is_draft_resource(resource: string) {
  return draft_resource_types.some(type => resource.startsWith(`${type}:`))
}

export interface DataSyncEvent {
  id: string
  type: 'refresh' | 'sync'
  resource: string
  sync_all?: boolean
  dirty_resources?: string[]
  timestamp: number
}
