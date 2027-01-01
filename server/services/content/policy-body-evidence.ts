import type { ArchiveNode } from '@stupig/stml'
import { createHash } from 'node:crypto'

/** Persist the exact authored tree independently of its MySQL JSON key order and cache wrapper. */
export function policy_body_hash(document: { nodes: readonly ArchiveNode[], frontMatter: { bodyFrom: number } }) {
  const canonical = JSON.stringify([document.frontMatter.bodyFrom, document.nodes], (_key, value: unknown) => {
    if (! value || typeof value !== 'object' || Array.isArray(value))
      return value
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? - 1 : Number(a !== b)))
  })
  return createHash('sha256').update(canonical).digest('hex')
}
