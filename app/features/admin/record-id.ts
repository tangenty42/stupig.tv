import { record_id } from '@shared/record-id'
import * as z from 'zod'

export const prefixes = { user: 'UID', action: 'OP', audit: 'AUD', decision: 'DEC' } as const
export type RecordType = keyof typeof prefixes
export interface RecordTarget { type: 'action' | 'audit', id: string }

export function record_input(type: Exclude<RecordType, 'decision'>) {
  const prefix = prefixes[type]
  return z.string().trim().transform((value, ctx) => {
    if (! value)
      return ''
    const match = /^(?:([a-z]+)\s*)?#(.*)$/iu.exec(value)
    if (match?.[1] && match[1].toUpperCase() !== prefix) {
      ctx.addIssue({ code: 'custom', message: `编号类型不匹配，请输入 ${prefix} 编号` })
      return z.NEVER
    }
    const id = match?.[2] ?? value
    if (! record_id.safeParse(id).success) {
      ctx.addIssue({ code: 'custom', message: `请输入有效编号，例如 ${prefix} #42` })
      return z.NEVER
    }
    return id
  }).default('')
}
