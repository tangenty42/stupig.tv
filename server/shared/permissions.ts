// 权限定义。每个权限项的 field 是写入用户 permissions 列表的字段名；
// 默认不授予任何权限；is_admin 用户等价于全部权限，其 permissions 列表保持为空。
export interface PermissionLevelDefinition {
  level: string
  name: string
  description: string
  /** false 表示管理员特有：只随 is_admin 生效，不能写进任何用户的 permissions 列表 */
  grantable?: boolean
}

export interface PermissionDefinition {
  field: string
  name: string
  unassigned_description: string
  /** 按权限从低到高排列，高级别蕴含低级别 */
  levels: readonly PermissionLevelDefinition[]
}

export const PERMISSIONS = [
  {
    field: 'admin_access',
    name: '控制台',
    unassigned_description: '无权访问控制台、不能以管理员身份访问用户主页',
    levels: [
      { level: 'readonly', name: '只读', description: '可查看用户列表、遮盖后的手机号、普通操作日志、运行状态及存储异常明细' },
      { level: 'full', name: '完全', description: '可管理用户，查看完整手机号、按手机号筛选或排序均受审计。管理员特有', grantable: false },
    ],
  },
  {
    field: 'action_subjects',
    name: '控制台·操作日志',
    unassigned_description: '不可查看或检索 ThirdSword 身份',
    levels: [{ level: 'inspect', name: '敏感主体排查', description: '配合控制台只读权限查看或反查完整 ThirdSword 身份，访问会被审计' }],
  },
  {
    field: 'story_access',
    name: '蠢猪档案',
    unassigned_description: '无权查看蠢猪档案的机密内容、不能管理蠢猪档案',
    levels: [
      { level: 'private_read', name: '机密可读', description: '查看蠢猪档案完整的机密内容、附件' },
      { level: 'full', name: '完全', description: '创建、编辑、删除蠢猪档案及其附件' },
    ],
  },
  {
    field: 'policy_access',
    name: '协议与政策',
    unassigned_description: '仅可查看已公开的协议与政策',
    levels: [{ level: 'full', name: '完全', description: '查看回答统计，管理协议草稿、附件、发布及排期' }],
  },
] as const satisfies PermissionDefinition[]

export type PermissionField = (typeof PERMISSIONS)[number]['field']
export type PermissionLevel = (typeof PERMISSIONS)[number]['levels'][number]['level']

export interface PermissionGrant {
  field: PermissionField
  level: PermissionLevel
}

export function get_permission_definition(field: string) {
  return PERMISSIONS.find(item => item.field === field)
}

export function is_valid_permission_grant(field: string, level: string) {
  const definition: PermissionDefinition | undefined = get_permission_definition(field)
  return !! definition && definition.levels.some(item => item.level === level && item.grantable !== false)
}

function level_rank(field: string, level: string) {
  const definition = get_permission_definition(field)
  return definition ? definition.levels.findIndex(item => item.level === level) : - 1
}

export function permission_grant_covers(grant: PermissionGrant, field: PermissionField, level: PermissionLevel) {
  return grant.field === field
    && is_valid_permission_grant(grant.field, grant.level)
    && level_rank(grant.field, grant.level) >= level_rank(field, level)
}

export function has_permission(
  source: { is_admin?: boolean, permissions?: readonly PermissionGrant[] | null } | null | undefined,
  field: PermissionField,
  level: PermissionLevel,
) {
  if (! source) {
    return false
  }
  if (source.is_admin) {
    return true
  }
  return (source.permissions ?? []).some(grant => permission_grant_covers(grant, field, level))
}

// 解析数据库 / cookie 中的 JSON 值：过滤未知项，同一 field 只保留最高级别。
export function normalize_permission_grants(input: unknown): PermissionGrant[] {
  if (! Array.isArray(input)) {
    return []
  }

  const by_field = new Map<string, PermissionGrant>()
  for (const raw of input) {
    if (! raw || typeof raw !== 'object') {
      continue
    }
    const { field, level } = raw as { field?: unknown, level?: unknown }
    if (typeof field !== 'string' || typeof level !== 'string' || ! is_valid_permission_grant(field, level)) {
      continue
    }
    const existing = by_field.get(field)
    if (! existing || level_rank(field, level) > level_rank(existing.field, existing.level)) {
      by_field.set(field, { field: field as PermissionField, level: level as PermissionLevel })
    }
  }
  return [... by_field.values()]
}

export function resolve_permission_grant(grant: PermissionGrant) {
  const definition = get_permission_definition(grant.field)
  const level = definition?.levels.find(item => item.level === grant.level)
  return {
    name: definition?.name ?? grant.field,
    level_name: level?.name ?? grant.level,
  }
}
