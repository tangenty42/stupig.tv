import type { PolicyKind } from '@shared/policies'
import type { EntryLabel } from '~/features/content/entry-labels'

const kinds = { agreement: '用户协议', notice: '告知', sharing: '可选共享', document: '纯展示' }

export function policy_identity(kind: PolicyKind, key: string): EntryLabel {
  return { text: `${kinds[kind]} / ${key}`, type: 'info', outlined: true }
}

function restored_label(version: number): EntryLabel {
  return { text: `恢复 第 ${version} 版`, type: 'info', outlined: true }
}

const editions = {
  current: { text: '正文', type: 'info' },
  history: { text: '历史', type: 'raw' },
  cancelled: { text: '已取消', type: 'raw' },
  scheduled: { text: '已排期', type: 'warning' },
  preview: { text: '预览', type: 'raw' },
} as const

export function policy_version_label(version: number, state: keyof typeof editions): EntryLabel {
  const { text, type } = editions[state]
  return { text: `${text} 第 ${version} 版`, type, outlined: false }
}

type Api = ReturnType<typeof useApi>['manage_policies']
type Body = Awaited<ReturnType<Api['getVersion']['query']>>

export function policy_body_labels(v: Pick<Body, 'key' | 'kind' | 'version' | 'state' | 'current'> & { restored?: number }, full: boolean): EntryLabel[] {
  const state = { version: v.version, live: v.state === 'live', cancelled: v.state === 'cancelled' }
  const labels = policy_version_labels(state, v.version === v.current, full ? v.restored : undefined)
  return full ? [policy_identity(v.kind, v.key), ... labels] : labels
}

type Entry = Awaited<ReturnType<Api['list']['query']>>['items'][number]
type Version = Awaited<ReturnType<Api['versions']['query']>>[number]

export type PolicyCardEntry = Pick<Entry, 'key' | 'version'> & Partial<Pick<Entry, 'kind' | 'editing' | 'scheduled'>> & { current?: boolean }

export function policy_entry_labels(entry: PolicyCardEntry, full: boolean): EntryLabel[] {
  const result = full && entry.kind ? [policy_identity(entry.kind, entry.key)] : []
  if (entry.version && entry.current === false)
    return [... result, policy_version_label(entry.version, 'history')]
  result.push(entry.version
    ? policy_version_label(entry.version, 'current')
    : { text: '尚未生效', type: 'raw', outlined: true })
  if (full && entry.editing)
    result.push({ text: '有草稿', type: 'info' })
  if (full && entry.scheduled)
    result.push({ text: '已排期', type: 'warning' })
  return result
}

export function policy_draft_labels(draft?: { revision: number, conflicted: boolean, restored?: number }): EntryLabel[] {
  const result: EntryLabel[] = []
  result.push(draft?.revision
    ? { text: '草稿', type: 'info' }
    : { text: '新建草稿', type: 'info', icon: 'lucide:plus' })
  if (draft?.conflicted)
    result.push({ text: '待合并', type: 'warning' })
  if (draft?.restored)
    result.push(restored_label(draft.restored))
  return result
}

type VersionState = Pick<Version, 'version' | 'cancelled' | 'live'>

function version_badge(v: VersionState, current: boolean): EntryLabel {
  if (! v.version)
    return { text: '草稿', type: 'info' }
  const state = v.cancelled ? 'cancelled' : current ? 'current' : v.live ? 'history' : 'scheduled'
  return policy_version_label(v.version, state)
}

export function policy_version_text(v: VersionState, current: boolean) {
  return version_badge(v, current).text
}

export function policy_version_labels(v?: VersionState, current = false, restored?: number): EntryLabel[] {
  const result: EntryLabel[] = []
  if (! v) {
    result.push({ text: '正文尚未生效', type: 'raw', outlined: true })
    return result
  }
  result.push(version_badge(v, current))
  if (restored)
    result.push(restored_label(restored))
  return result
}
