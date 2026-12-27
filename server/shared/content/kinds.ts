import type { ArchiveKind } from '@stupig/stml'

export type ContentKind = ArchiveKind

interface ContentKindDefinition {
  name: string
  access: 'story_access' | 'policy_access'
  privateContent: boolean
  carousel: boolean
  attachments: 'direct' | 'versioned'
  originalRead: 'private_read' | 'full'
}

export const content_kinds = {
  story: { name: '档案', access: 'story_access', privateContent: true, carousel: true, attachments: 'direct', originalRead: 'private_read' },
  legal: { name: '协议', access: 'policy_access', privateContent: false, carousel: false, attachments: 'versioned', originalRead: 'full' },
} as const satisfies Record<ContentKind, ContentKindDefinition>
