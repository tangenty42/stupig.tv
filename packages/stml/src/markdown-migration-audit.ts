import type { ArchiveDocument, ArchiveNode, PublicArchiveNode } from './core.ts'
import { publicArchive } from './core.ts'
import { parseArchiveReference } from './references.ts'

type Identity = number | string
type Placement = 'cover' | 'link' | 'image' | 'media'
type ArchiveTree = ArchiveNode | PublicArchiveNode

export interface MigrationAttachment {
  id: Identity
  path: string
  isFolder?: boolean
  isPrivate?: boolean
  hasRedacted?: boolean
}

export interface MigrationCatalog {
  attachments: readonly MigrationAttachment[]
  stories: readonly { id: Identity, title: string }[]
}

export interface MigrationDestination {
  scheme: 'att' | 'content'
  target: string
  suffix: string
  placement: Placement
  folderCard?: boolean
}

export interface LegacyArchiveFacts {
  privateRegions: number
  ambiguousPrivacy: boolean
  references: readonly MigrationDestination[]
  publicReferences: readonly MigrationDestination[]
  malformedReferences?: number
  scannerOnlyReferences?: number
}

export interface MigrationAuditIssue {
  code: string
  severity: 'warning' | 'blocked'
  count: number
}

function nameKey(name: string) {
  return name.normalize('NFC').toLowerCase()
}

function indexNames<T>(items: readonly T[], name: (item: T) => string) {
  const index = new Map<string, T | null>()
  for (const item of items) {
    const key = nameKey(name(item))
    index.set(key, index.has(key) ? null : item)
  }
  return index
}

function archiveFacts(nodes: readonly ArchiveTree[], cover?: string) {
  const references: MigrationDestination[] = []
  let redactions = 0
  let unexpectedGood = 0

  function add(destination: string | undefined, placement: Placement, folderCard = false) {
    const reference = destination && parseArchiveReference(destination)
    if (reference)
      references.push({ scheme: reference.scheme, target: reference.target, suffix: reference.suffix, placement, folderCard })
  }
  function visit(node: ArchiveTree) {
    if (node.type === 'redacted') {
      redactions ++
      return
    }
    if (node.type === 'text')
      return
    if (node.tag === 'good')
      unexpectedGood ++
    add(node.attrs.href, 'link')
    switch (node.tag) {
      case 'file-card':
      case 'link-card':
        add(node.attrs.src, 'link', node.tag === 'file-card')
        break
      case 'img':
      case 'image-card':
        add(node.attrs.src, 'image')
        break
      case 'video':
      case 'audio':
      case 'source':
        add(node.attrs.src, 'media')
        add(node.attrs.poster, 'image')
        break
    }
    for (const child of node.children)
      visit(child)
  }
  add(cover, 'cover')
  for (const node of nodes)
    visit(node)
  return { references, redactions, unexpectedGood }
}

function difference(left: readonly string[], right: readonly string[]) {
  const counts = new Map<string, number>()
  for (const key of left)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  for (const key of right)
    counts.set(key, (counts.get(key) ?? 0) - 1)
  let missing = 0
  let added = 0
  for (const count of counts.values()) {
    if (count > 0)
      missing += count
    else
      added -= count
  }
  return { missing, added }
}

export function auditArchiveMigration(document: ArchiveDocument, legacy: LegacyArchiveFacts, catalog: MigrationCatalog) {
  const attachments = indexNames(catalog.attachments, item => item.path)
  const stories = indexNames(catalog.stories, item => item.title)
  const issues: MigrationAuditIssue[] = []

  function issue(code: string, severity: MigrationAuditIssue['severity'], count: number) {
    if (count > 0)
      issues.push({ code, severity, count })
  }

  function isPrivateAttachment(item: MigrationAttachment) {
    if (item.isPrivate !== undefined)
      return item.isPrivate
    const key = nameKey(item.path)
    if (! key.split('/').some(segment => segment.endsWith('.good')))
      return false
    if (item.isFolder || key.endsWith('.good'))
      return true
    const original = attachments.get(`${key}.good`)
    return ! original || !! original.isFolder
  }

  function referenceKeys(references: readonly MigrationDestination[], publicView: boolean) {
    const keys: string[] = []
    let missing = 0
    let ambiguous = 0
    let restrictedWithRedaction = 0
    let restrictedWithoutRedaction = 0
    for (const reference of references) {
      const { scheme, suffix, placement } = reference
      const name = nameKey(reference.target)
      const item = scheme === 'att' ? attachments.get(name) : stories.get(name)
      if (item === null)
        ambiguous ++
      if (! item || ('isFolder' in item && item.isFolder && placement !== 'link')) {
        missing ++
        keys.push(JSON.stringify([scheme, placement, 'unresolved', name, suffix]))
        continue
      }
      if (! ('path' in item)) {
        keys.push(JSON.stringify([scheme, placement, String(item.id), suffix]))
        continue
      }
      const format = item.isFolder ? (reference.folderCard ? 'folder-card' : 'folder-link') : 'file'
      if (publicView && isPrivateAttachment(item)) {
        const twin = ! item.isFolder && name.endsWith('.good') && item.hasRedacted !== false
          ? attachments.get(name.slice(0, - 5))
          : null
        const replacement = placement !== 'cover' && twin && ! twin.isFolder && ! isPrivateAttachment(twin) ? String(twin.id) : null
        if (replacement === null)
          restrictedWithoutRedaction ++
        else
          restrictedWithRedaction ++
        keys.push(JSON.stringify([scheme, placement, format, replacement ? 'redacted' : 'denied', replacement ?? String(item.id), suffix]))
      }
      else {
        keys.push(JSON.stringify([scheme, placement, format, String(item.id), suffix]))
      }
    }
    return { keys, missing, ambiguous, restrictedWithRedaction, restrictedWithoutRedaction }
  }

  const candidate = archiveFacts(document.nodes, document.meta?.cover)
  const oldFull = referenceKeys(legacy.references, false)
  const newFull = referenceKeys(candidate.references, false)
  const fullDiff = difference(oldFull.keys, newFull.keys)
  issue('legacy-reference-unresolved', 'warning', oldFull.missing)
  issue('legacy-reference-syntax', 'warning', legacy.malformedReferences ?? 0)
  issue('legacy-index-renderer-disagree', 'warning', legacy.scannerOnlyReferences ?? 0)
  issue('reference-name-ambiguous', 'blocked', Math.max(oldFull.ambiguous, newFull.ambiguous))
  issue('reference-missing-after-conversion', 'blocked', fullDiff.missing)
  issue('reference-added-after-conversion', 'blocked', fullDiff.added)
  issue('legacy-private-boundary-ambiguous', 'blocked', Number(legacy.ambiguousPrivacy))

  const projection = publicArchive(document)
  const visible = projection ? archiveFacts(projection.nodes, projection.meta.cover) : null
  const newPublic = visible ? referenceKeys(visible.references, true) : null
  const publicPrivateReferencesWithRedaction = newPublic?.restrictedWithRedaction ?? 0
  const publicPrivateReferencesWithoutRedaction = newPublic?.restrictedWithoutRedaction ?? 0
  issue('public-projection-unavailable', 'blocked', Number(! visible))
  if (visible && newPublic) {
    issue('public-projection-good-node', 'blocked', visible.unexpectedGood)
    issue('private-region-count-changed', 'blocked', Math.abs(legacy.privateRegions - visible.redactions))
    if (! legacy.ambiguousPrivacy) {
      const oldPublic = referenceKeys(legacy.publicReferences, true)
      const publicDiff = difference(oldPublic.keys, newPublic.keys)
      issue('public-reference-missing-after-conversion', 'blocked', publicDiff.missing)
      issue('public-reference-added-after-conversion', 'blocked', publicDiff.added)
    }
    // The prototype has no permission-aware adapter for these destinations.
    issue('public-private-attachment-resolver-required', 'blocked', publicPrivateReferencesWithRedaction + publicPrivateReferencesWithoutRedaction)
  }

  return {
    issues,
    legacyReferences: legacy.references.length,
    htmlReferences: candidate.references.length,
    legacyPrivateRegions: legacy.privateRegions,
    htmlRedactions: visible?.redactions ?? 0,
    legacyPublicReferences: legacy.publicReferences.length,
    htmlPublicReferences: visible?.references.length ?? 0,
    publicPrivateReferencesWithRedaction,
    publicPrivateReferencesWithoutRedaction,
  }
}
