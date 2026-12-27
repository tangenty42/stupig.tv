import type { MyBadgeType } from '~/utils/badge'

export interface EntryLabel {
  text: string
  type: MyBadgeType
  outlined?: boolean
  icon?: string
}
