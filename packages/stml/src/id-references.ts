import type { ArchiveKind } from './front-matter.ts'
import type { ArchiveReference } from './references.ts'
import { parseArchiveReference } from './references.ts'
import { forbiddenUrlChars, splitReferenceSuffix } from './urls.ts'

export type ReferenceKind = ArchiveReference['scheme']

export function allowsReferenceKind(kind: ArchiveKind, scheme: ReferenceKind) {
  return scheme === 'att' || scheme === kind
}

export function crossKindReferenceMessage(kind: ArchiveKind) {
  return kind === 'story' ? '档案不能引用协议' : '协议不能引用档案'
}

export const coverAccessMessages = {
  privateCover: '封面不能使用机密附件，请改用公开图片或删减版！',
  originalCover: '封面不能使用需要原图权限的图片，请改用有公开显示版的图片！',
}

/** A story cover is always public, even for an editor who can see the original. */
export function coverAccessProblem(isPrivate?: boolean, originalOnly?: boolean) {
  if (isPrivate)
    return 'privateCover' as const
  if (originalOnly)
    return 'originalCover' as const
}

export interface IdReference {
  scheme: ReferenceKind
  id: string
  version?: number
  /** Explicit legal /latest uses the current edition, without pinning a number. */
  latest?: true
  suffix: string
}

export interface DisplayReference extends Omit<IdReference, 'id'> {
  name: string
}

const idValue = /^[1-9]\d{0,19}$/u
const maxId = '18446744073709551615'

export function validReferenceId(id: string) {
  return idValue.test(id) && (id.length < maxId.length || id <= maxId)
}

export function referenceProtocol(value: string) {
  const match = /^(att|story|legal)(?:-id|_id)?:/iu.exec(value)
  return match?.[1]?.toLowerCase() as ReferenceKind | undefined
}

export function parseIdReference(value: string): IdReference | null {
  const { path, suffix } = splitReferenceSuffix(value)
  const match = /^(att|story|legal)-id:\/\/([1-9]\d{0,19})(?:\/([1-9]\d{0,9}|latest))?$/u.exec(path)
  if (! match)
    return null
  const [, kind, id, versionText] = match
  const scheme = kind as ReferenceKind
  if (! validReferenceId(id!) || forbiddenUrlChars.test(suffix))
    return null
  if (scheme !== 'legal')
    return versionText === undefined ? { scheme, id: id!, suffix } : null
  if (versionText === 'latest')
    return { scheme, id: id!, latest: true, suffix }
  const version = versionText === undefined ? undefined : Number(versionText)
  if (version !== undefined && version > 4_294_967_295)
    return null
  return { scheme, id: id!, version, suffix }
}

function referenceEnding({ scheme, version, latest, suffix }: Omit<IdReference, 'id'>) {
  if (scheme !== 'legal')
    return suffix
  if (latest)
    return `/latest${suffix}`
  return version === undefined ? suffix : `/${version}${suffix}`
}

export function formatIdReference(ref: IdReference) {
  return `${ref.scheme}-id://${ref.id}${referenceEnding(ref)}`
}

export function parseDisplayReference(value: string): DisplayReference | null {
  const parsed = parseArchiveReference(value)
  if (! parsed)
    return null
  if (parsed.scheme !== 'legal')
    return { scheme: parsed.scheme, name: parsed.target, suffix: parsed.suffix }
  // Historical STML treats an omitted edition and /latest alike. Editing requires an explicit choice.
  const edition = parsed.target.endsWith('/latest') ? { latest: true as const } : { version: parsed.version }
  return { scheme: parsed.scheme, name: parsed.policyKey, ... edition, suffix: parsed.suffix }
}

export function formatDisplayReference(ref: DisplayReference) {
  const { scheme, name } = ref
  return `${scheme}://${name}${referenceEnding(ref)}`
}

export function parseStmlReference(value: string) {
  return parseIdReference(value) ?? parseArchiveReference(value)
}

const referenceNames = { att: '附件', story: '档案', legal: '协议' }

/** Preserve the original suffix for editing and historical reads. Enforce this on authored links. */
export function referenceQueryIssue(value: string) {
  if (! value.includes('?'))
    return
  // An invalid character inside a parameter shouldn't mask the unsupported query.
  const { path, suffix } = splitReferenceSuffix(value)
  const ref = suffix.startsWith('?') && parseStmlReference(path)
  if (ref)
    return { code: 'E42', message: `${referenceNames[ref.scheme]}链接不支持查询参数，请删除 ? 及其后的参数。可以保留 # 锚点。` } as const
}

export function requiresLegalVersion(kind: ArchiveKind) {
  return kind === 'legal'
}

export function hasLegalVersion(ref: { version?: number, latest?: true }) {
  return ref.version !== undefined || ref.latest === true
}
