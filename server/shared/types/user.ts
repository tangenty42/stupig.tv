import type { PermissionGrant } from '@shared/permissions'

export interface User {
  id: number
  username: string
  phone: string
  avatar_file: string | null
  /** OSS ETag of the avatar object; rendered as `?version=` to bust the immutable cache. */
  avatar_version: string | null
  is_verified: boolean
  is_admin: boolean
  permissions?: PermissionGrant[]
}

export interface Profile {
  id: number
  username: string
  phone: string | null
  avatar_file: string | null
  avatar_version: string | null
  birthday: string | null
  created_at: string
  last_seen_at: string | null
  is_online: boolean | null
  is_verified: boolean
  is_admin: boolean
  is_banned: boolean
  verified_note: string | null
  editable: boolean
  /** 本人可读完整号码。拥有『控制台』权限者只能看到他人的遮盖号码。 */
  sensitive_readable: boolean
  permissions: PermissionGrant[]
}

export interface AdminUser {
  id: number
  username: string
  /** 列表仅返回遮盖号码，包含本人。 */
  phone: string | null
  avatar_file: string | null
  avatar_version: string | null
  is_verified: boolean
  is_admin: boolean
  is_banned: boolean
  created_at: string
  last_online_at: string | null
  is_online: boolean | null
  verified_note: string | null
  permissions: PermissionGrant[]
}

export const ADMIN_FILTER_FIELDS = [
  'id',
  'username',
  'phone',
  'is_verified',
  'is_admin',
  'is_banned',
  'created_at',
] as const satisfies readonly (keyof AdminUser)[]

export interface AdminUserList {
  total: number
  users: AdminUser[]
}
