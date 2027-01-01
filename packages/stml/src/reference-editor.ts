import type { ChangeDesc, EditorState, Extension, Range } from '@codemirror/state'
import type { ArchiveKind } from './core.ts'
import type { DisplayReference, IdReference } from './id-references.ts'
import type { ReferenceEditorLookup, ReferenceEditorRequest, ReferenceEditorTarget } from './reference-editor-types.ts'
import type { ReferenceOccurrence } from './reference-occurrences.ts'
import { completionStatus } from '@codemirror/autocomplete'
import { invertedEffects, undoDepth } from '@codemirror/commands'
import { Annotation, StateEffect, StateField, Transaction } from '@codemirror/state'
import { Decoration, EditorView, hoverTooltip, ViewPlugin } from '@codemirror/view'
import { parseArchive } from './core.ts'
import { allowsReferenceKind, coverAccessMessages, coverAccessProblem, crossKindReferenceMessage, formatDisplayReference, formatIdReference, hasLegalVersion, parseDisplayReference, parseIdReference, referenceProtocol, requiresLegalVersion } from './id-references.ts'
import { referenceLookupNameLimit } from './reference-editor-types.ts'
import { applyReferenceChanges, encodeReferenceReplacement, referenceOccurrences } from './reference-occurrences.ts'
import { splitReferenceSuffix } from './urls.ts'

type Status = keyof typeof coverAccessMessages | 'plain' | 'navigation' | 'offline' | 'directory' | 'self' | 'bound' | 'pending' | 'invalid' | 'missing' | 'ambiguous' | 'review' | 'versionRequired' | 'wrongKind'
interface Binding {
  occurrence: ReferenceOccurrence
  status: Status
  target?: ReferenceEditorTarget
  id?: IdReference
  pinned: boolean
  serial: number
  detached?: 'broken' | 'inactive'
  reviewText?: string
}

export interface ReferenceEditorSnapshot {
  positions?: { from: number, to: number, length: number }[]
  /** Draft source is available even while a reference prevents publication. */
  source: string
  text: string
  targets: ReferenceEditorTarget[]
  pendingCards?: string[]
  problem: { from: number, line: number, message: string, pending?: boolean } | null
}

/** Project a strict diagnostic back into the same revision of the editable document. */
export function editorPosition(snapshot: ReferenceEditorSnapshot, offset: number) {
  let delta = 0
  for (const { from, to, length } of snapshot.positions ?? []) {
    if (offset < from + delta)
      break
    if (offset < from + delta + length)
      return from + Math.min(offset - from - delta, to - from)
    delta += length - (to - from)
  }
  return offset - delta
}

const commonProblems = { ... coverAccessMessages, plain: '', navigation: '版本目录不能直接引用，请选择目录内的文件或文件夹', offline: '引用查询失败，重新聚焦后重试', directory: '目录请使用 file-card 或不带文字的 link-card', self: '档案不能引用自身', pending: '正在核对引用', invalid: '引用格式无效或没有匹配目标', missing: '原目标已不可用，请重新选择', ambiguous: '找到重名目标，请选择具体项目', review: '引用身份需要核对，请恢复引用结构或重新选择', versionRequired: '协议正文中请显式指定数字版号或 /latest' }
const clipboardType = 'application/x-stupig-stml-references+json'
export const referencePresentation = Annotation.define<boolean>()

function scan(text: string, kind: ArchiveKind) {
  const archive = parseArchive(text, { kind, lintFormatting: false })
  return { occurrences: referenceOccurrences(text, archive, 'editor'), diagnostics: archive.diagnostics }
}

// Recovered buffers from the two-part editor stored "ID + en space + path".
// Only strip a matching helper at an actual reference position during load.
function recoverLegacyReferences(source: string, kind: ArchiveKind) {
  const gap = '\u2002'
  if (! source.includes(gap))
    return source
  const changes = scan(source, kind).occurrences.flatMap((occurrence) => {
    const { destination } = occurrence
    const at = destination.indexOf(gap)
    if (at < 1)
      return []
    const address = destination.slice(0, at)
    const id = parseIdReference(address)
    if (! id || ! destination.startsWith(`${id.scheme}://`, at + 1))
      return []
    return [{ ... occurrence, insert: encodeReferenceReplacement(source, occurrence, address) }]
  })
  return applyReferenceChanges(source, changes)
}

function mapped(binding: Binding, changes: ChangeDesc, edges = 1): Binding {
  const { occurrence } = binding
  const map = ({ from, to }: { from: number, to: number }) => ({ from: changes.mapPos(from, - edges), to: changes.mapPos(to, edges) })
  return { ... binding, occurrence: { ... occurrence, ... map(occurrence), value: map(occurrence.value) } }
}

// Inverse effects contain pre-edit offsets. CodeMirror maps history effects
// through post-edit changes, which may be shorter than the original document.
// Reconcile with the syntax tree of the restored document instead.
const restoreState = StateEffect.define<Binding[]>()
const setBinding = StateEffect.define<Binding>()

function bindingKey(occurrence: Pick<ReferenceOccurrence, 'from' | 'to'>) {
  return `${occurrence.from}:${occurrence.to}`
}

function reviewKey(destination: string) {
  const ref = parseDisplayReference(destination)
  return ref ? formatDisplayReference({ ... ref, name: ref.name.normalize('NFC').toLowerCase(), suffix: '' }) : destination
}

function sameOccurrence(a: ReferenceOccurrence, b: ReferenceOccurrence) {
  return a.destination === b.destination && a.context === b.context && a.tag === b.tag && a.confidential === b.confidential
}

// The server resolves identities. Query strings and fragments belong to each
// occurrence, even when the same target is used in several different cards.
function lookupTerms<T extends IdReference | DisplayReference>(references: T[]) {
  const terms: Omit<T, 'suffix'>[] = []
  const positions = new Map<string, number>()
  const indexes = references.map(({ suffix: _suffix, ... term }) => {
    const key = JSON.stringify(term)
    const index = positions.get(key)
    if (index !== undefined)
      return index
    const next = terms.length
    positions.set(key, next)
    terms.push(term)
    return next
  })
  return { terms, indexes }
}

function matching(target: ReferenceEditorTarget, occurrence: ReferenceOccurrence, kind: ArchiveKind, requested: IdReference | DisplayReference) {
  if (target.scheme !== requested.scheme || ! allowsReferenceKind(kind, target.scheme))
    return false
  if (target.scheme === 'legal' && requiresLegalVersion(kind) && ! hasLegalVersion(requested))
    return false
  if (occurrence.tag === 'content-card')
    return target.scheme === kind
  if (target.scheme !== 'att')
    return occurrence.tag === 'link-card'
  if ('name' in requested && splitReferenceSuffix(occurrence.destination).path.endsWith('/') && ! target.folder)
    return false
  if (occurrence.tag === 'iframe-card')
    return false
  if (occurrence.context === 'cover' || occurrence.context === 'media')
    return ! target.folder && !! target.image
  return ! target.folder || occurrence.tag === 'file-card' || occurrence.tag === 'link-card'
}

const theme = EditorView.baseTheme({
  '.cm-reference-resolved:hover': { textDecoration: 'underline', textUnderlineOffset: '3px' },
  '.cm-reference-issue': { textDecoration: 'underline wavy', textUnderlineOffset: '3px' },
  '.cm-reference-path': { padding: '4px 8px', maxWidth: 'min(36rem, 80vw)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
})

export function createReferenceEditor(options: { kind: ArchiveKind, scope: () => string | null, isNavigationFolder?: (path: string) => boolean, lookup: ReferenceEditorLookup, report: (snapshot: ReferenceEditorSnapshot) => void }) {
  let serial = 0
  let pendingEdit = new Set<number>()
  let generation = 0
  let lastSource: string | null = null
  let retainedLineEndings: { original: string, normalized: string } | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let view: EditorView | undefined
  let currentScope: string | null = null
  const legal = options.kind === 'legal'
  const problems = { ... commonProblems, wrongKind: crossKindReferenceMessage(options.kind) }
  function initial(occurrence: ReferenceOccurrence): Binding {
    const address = occurrence.destination
    const scheme = referenceProtocol(address.trimStart())
    if (! scheme)
      return { occurrence, status: 'plain', serial: ++ serial, pinned: false }
    if (! allowsReferenceKind(options.kind, scheme))
      return { occurrence, status: 'wrongKind', serial: ++ serial, pinned: false }
    const id = parseIdReference(address) ?? undefined
    const name = id ? null : parseDisplayReference(address)
    // An oversized decoded term would invalidate the whole lookup batch.
    if (name && name.name.length > referenceLookupNameLimit)
      return { occurrence, status: 'invalid', serial: ++ serial, pinned: false }
    if (name?.scheme === 'att' && options.isNavigationFolder?.(name.name))
      return { occurrence, status: 'navigation', serial: ++ serial, pinned: false }
    const ref = id ?? name
    const status = ! ref ? 'invalid' : requiresLegalVersion(options.kind) && ref.scheme === 'legal' && ! hasLegalVersion(ref) ? 'versionRequired' : 'pending'
    return { occurrence, id, serial: ++ serial, status, pinned: !! id }
  }
  function loadedBindings(text: string) {
    return scan(text, options.kind).occurrences.map((occurrence): Binding => {
      const binding = initial(occurrence)
      // A saved name is unfinished input. Never bind it to a newly created
      // namesake just because another tab reopens or receives this draft.
      return binding.status === 'pending' && ! binding.id ? { ... binding, status: 'review' } : binding
    })
  }
  const field = StateField.define<Binding[]>({
    create: state => loadedBindings(state.doc.toString()),
    update(previous, tr) {
      const replacement = tr.effects.findLast(effect => effect.is(restoreState))
      const old = replacement && replacement.is(restoreState) ? replacement.value : previous
      let next = old
      // Presentation transactions already carry bindings from the new syntax tree.
      // Undo/redo still need to reconcile ranges affected by intervening edits.
      if ((tr.docChanged || replacement) && ! (replacement && tr.annotation(referencePresentation))) {
        const { occurrences, diagnostics } = scan(tr.newDoc.toString(), options.kind)
        // The formatter preserves the order and meaning of references, including
        // same-name references with different IDs. Other bulk edits have no such guarantee.
        const restoring = replacement && old.length === occurrences.length && old.every(binding => ! binding.detached)
        const formatting = tr.isUserEvent('input.format') && occurrences.length === old.length
          && occurrences.every((occurrence, index) => ! old[index]!.detached && sameOccurrence(occurrence, old[index]!.occurrence))
        const changed: { from: number, to: number }[] = []
        tr.changes.iterChangedRanges((from, to) => changed.push({ from, to }))
        let changeIndex = 0
        const exact = new Map<string, Binding>()
        const guarded: Binding[] = []
        const displaced = new Set<string>()
        const recognized = new Set(occurrences.map(bindingKey))
        for (const binding of old) {
          if (replacement || formatting) {
            exact.set(bindingKey(binding.occurrence), binding)
            continue
          }
          const { from, to } = binding.occurrence
          const raw = tr.startState.sliceDoc(from, to)
          while (changed[changeIndex] && changed[changeIndex]!.to <= from)
            changeIndex ++
          const edit = changed[changeIndex]
          const containsValue = edit && edit.from <= from && edit.to >= to && (edit.from < from || edit.to > to)
          const inner = mapped(binding, tr.changes, - 1)
          const intact = inner.occurrence.to > inner.occurrence.from
            && tr.newDoc.sliceString(inner.occurrence.from, inner.occurrence.to) === raw
          // A name character inserted at the edge of an active value is an
          // ordinary edit. For a detached value, only the surviving bytes count.
          const outer = mapped(binding, tr.changes)
          const tracked = intact && (binding.detached || recognized.has(bindingKey(inner.occurrence))) ? inner : outer
          const range = tracked.occurrence
          if (! containsValue && recognized.has(bindingKey(range)) && (! binding.detached || intact || binding.status === 'review')) {
            exact.set(bindingKey(range), tracked)
            continue
          }
          if (! binding.id && ! binding.pinned && binding.status !== 'review')
            continue
          const survives = intact && ! containsValue
          // Replacement text can occupy the old range while its reference
          // reappears elsewhere in this transaction. A name match only flags review.
          if (! survives)
            displaced.add(reviewKey(binding.occurrence.destination))
          if (range.from < range.to) {
            const detached: Binding = survives && ((binding.id && binding.pinned) || binding.status === 'review')
              ? { ... inner, detached: 'inactive', serial: binding.detached ? binding.serial : ++ serial }
              : { ... tracked, id: undefined, target: undefined, detached: 'inactive', status: 'review',
                  reviewText: binding.reviewText ?? raw, serial: ++ serial }
            guarded.push(detached)
          }
        }
        // A widened or replaced span may overlap several parsed references.
        // Require explicit selection for each of them instead of inheriting an ID by name.
        let guardIndex = 0
        let guardEnd = - 1
        const keep = replacement ? old.filter(binding => binding.detached && ! recognized.has(bindingKey(binding.occurrence))) : []
        const guardedRanges = guarded.sort((a, b) => a.occurrence.from - b.occurrence.from)
        next = occurrences.map((occurrence, index) => {
          const prior = restoring || formatting ? old[index] : exact.get(bindingKey(occurrence))
          while (guardedRanges[guardIndex] && guardedRanges[guardIndex]!.occurrence.from < occurrence.to) {
            const binding = guardedRanges[guardIndex ++]!
            guardEnd = Math.max(guardEnd, binding.occurrence.to)
          }
          if (! prior) {
            const fresh = initial(occurrence)
            const needsReview = guardEnd > occurrence.from || (displaced.size > 0 && displaced.has(reviewKey(occurrence.destination)))
            if (fresh.id || fresh.status === 'plain' || tr.isUserEvent('input.complete'))
              return fresh
            return needsReview ? { ... fresh, pinned: true, status: 'review' } : fresh
          }
          // Generated ID updates are excluded from history. On undo/redo the
          // restored binding must win over the ID left by the later lookup.
          if (replacement && (tr.isUserEvent('undo') || tr.isUserEvent('redo')) && ! prior.detached && prior.status !== 'review') {
            if (prior.id && prior.pinned)
              return { ... prior, occurrence, status: 'pending', serial: ++ serial }
            return { ... prior, occurrence, serial: ++ serial }
          }
          // Captions, a surrounding <good> or repaired tags change the context
          // without selecting a new target for a reopened draft name.
          if (prior.status === 'review' && prior.occurrence.destination === occurrence.destination)
            return { ... prior, occurrence, detached: undefined }
          if (! sameOccurrence(prior.occurrence, occurrence))
            return initial(occurrence)
          if (prior.detached && prior.id)
            return { ... prior, occurrence, detached: undefined, status: 'pending', serial: ++ serial }
          return { ... prior, occurrence, detached: undefined }
        })
        let occurrenceIndex = 0
        for (const binding of guardedRanges) {
          const { from, to } = binding.occurrence
          while (occurrences[occurrenceIndex] && occurrences[occurrenceIndex]!.to <= from)
            occurrenceIndex ++
          const affected = occurrences[occurrenceIndex]
          if (binding.id) {
            keep.push(binding)
          }
          else if (! affected || affected.from >= to) {
            const text = tr.newDoc.sliceString(from, to)
            if (referenceProtocol(text.trim()) || (binding.reviewText && text.includes(binding.reviewText)))
              keep.push(binding)
          }
        }
        // Keep the identity in case the author restores the tag. Only malformed
        // markup needs a warning while detached. A comment is valid literal text.
        for (const binding of keep) {
          const { from, to } = binding.occurrence
          const broken = diagnostics.some(issue => issue.severity === 'error' && issue.from < to && issue.to > from)
          next.push({ ... binding, detached: broken ? 'broken' : 'inactive' })
        }
        next.sort((a, b) => a.occurrence.from - b.occurrence.from)
      }
      const updates = tr.effects.flatMap(effect => effect.is(setBinding) ? [effect.value] : [])
      if (! updates.length)
        return next
      const byRange = new Map(updates.map(binding => [bindingKey(binding.occurrence), binding]))
      return next.map((binding) => {
        const updated = byRange.get(bindingKey(binding.occurrence))
        return updated && updated.occurrence.destination === binding.occurrence.destination ? { ... updated, occurrence: binding.occurrence } : binding
      })
    },
  })

  function snapshot(state: EditorState): ReferenceEditorSnapshot {
    const text = state.doc.toString()
    const bindings = state.field(field).filter(binding => ! binding.detached)
    const targets = [... new Map(bindings.flatMap(binding => binding.status === 'bound' && binding.target ? [[`${binding.target.scheme}/${binding.target.id}/${binding.target.version ?? ''}`, binding.target]] : [])).values()]
    const changes = bindings.flatMap(({ id, occurrence, pinned }) => {
      const address = pinned && id && formatIdReference(id)
      return address && address !== occurrence.destination
        ? [{ ... occurrence, insert: encodeReferenceReplacement(text, occurrence, address) }]
        : []
    })
    const source = applyReferenceChanges(text, changes)
    const positions = changes.map(({ from, to, insert }) => ({ from, to, length: insert.length }))
    const result = { source, positions, text, targets }
    const bad = state.field(field).find(binding => binding.detached
      ? binding.detached === 'broken'
      : binding.status !== 'plain' && (binding.status !== 'bound' || ! binding.id))
    if (bad) {
      const pendingCards = bindings.flatMap(({ status, id }) =>
        status === 'pending' && id ? [`${id.scheme}/${id.id}/${id.version ?? ''}`] : [])
      const from = bad.occurrence.value.from
      return { ... result, pendingCards, problem: { from, line: state.doc.lineAt(from).number, ... (! bad.detached && bad.status === 'pending' ? { pending: true } : {}), message: bad.detached ? problems.review : bad.status === 'bound' ? problems.invalid : problems[bad.status] } }
    }
    return { ... result, problem: null }
  }

  function notify(state: EditorState) {
    const result = snapshot(state)
    if (retainedLineEndings && result.source === retainedLineEndings.normalized)
      result.source = retainedLineEndings.original
    lastSource = result.source
    options.report(result)
  }

  // A lookup supplies identity. The author controls the edition and suffix.
  function present(editor: EditorView, entries: readonly { binding: Binding, target: ReferenceEditorTarget | null, display?: DisplayReference }[]) {
    const text = editor.state.doc.toString()
    const changes = []
    const updates = new Map<number, Binding>()
    for (const { binding, target, display } of entries) {
      const { occurrence } = binding
      const id = binding.id ?? (target && display
        ? { scheme: target.scheme, id: target.id, version: display.version, latest: display.latest, suffix: display.suffix }
        : undefined)
      if (id && ! binding.pinned) {
        changes.push({ from: occurrence.from, to: occurrence.to, insert: encodeReferenceReplacement(text, occurrence, formatIdReference(id)) })
      }
      updates.set(binding.serial, { ... binding, id, pinned: true, target: target ?? undefined,
        status: target ? issue(target, occurrence) ?? 'bound' : 'missing' })
    }
    if (! changes.length) {
      editor.dispatch({ effects: [... updates.values()].map(binding => setBinding.of(binding)), annotations: Transaction.addToHistory.of(false) })
      return
    }
    const changeSet = editor.state.changes(changes.sort((a, b) => a.from - b.from))
    const next = editor.state.field(field).map(binding => mapped(updates.get(binding.serial) ?? binding, changeSet))
    const positions = scan(changeSet.apply(editor.state.doc).toString(), options.kind).occurrences
    const byFrom = new Map(next.filter(binding => ! binding.detached).map(binding => [binding.occurrence.from, binding]))
    const seeded = positions.map((occurrence) => {
      const binding = byFrom.get(occurrence.from)
      return binding ? { ... binding, occurrence } : initial(occurrence)
    })
    const finishInput = entries.some(({ binding }) => pendingEdit.has(binding.serial)) && undoDepth(editor.state) > 0
    editor.dispatch({ changes: changeSet, effects: restoreState.of([... seeded, ... next.filter(binding => binding.detached)]),
      annotations: [referencePresentation.of(true), finishInput ? Transaction.userEvent.of('input.type.compose') : Transaction.addToHistory.of(false)] })
  }

  function issue(target: ReferenceEditorTarget, occurrence: ReferenceOccurrence) {
    if (occurrence.context === 'cover')
      return coverAccessProblem(target.private, target.originalOnly)
    if (legal && target.folder && occurrence.context === 'link')
      return 'directory' as const
    if (options.kind === 'story' && target.scheme === 'story' && target.id === options.scope())
      return 'self' as const
  }

  function inAddress(editor: EditorView, binding: Binding) {
    const { occurrence } = binding
    const head = editor.state.selection.main.head
    return editor.hasFocus && head >= occurrence.value.from
      && (head < occurrence.value.to || (head === occurrence.value.to && editor.state.selection.main.assoc <= 0))
  }

  async function resolve(refresh: boolean) {
    const editor = view
    if (! editor)
      return
    if (editor.compositionStarted) {
      schedule(refresh)
      return
    }
    const scope = options.scope()
    const run = ++ generation
    // A selected directory is still a query for its children.
    const available = editor.state.field(field).filter(binding => ! binding.detached
      && (binding.pinned || ! splitReferenceSuffix(binding.occurrence.destination).path.endsWith('/') || ! inAddress(editor, binding)))
    const selected = available.filter(binding => binding.status === 'pending' || binding.status === 'offline' || (refresh && binding.status !== 'review' && binding.pinned && binding.id))
    const identities = selected.filter(binding => binding.pinned && binding.id)
    const names = selected.flatMap((binding) => {
      const ref = ! binding.pinned && parseDisplayReference(binding.occurrence.destination)
      return ref ? [{ binding, ref }] : []
    })
    if (! identities.length && ! names.length)
      return
    try {
      const idTerms = lookupTerms(identities.map(binding => binding.id!))
      const nameTerms = lookupTerms(names.map(item => item.ref))
      const jobs = []
      for (let i = 0; i < Math.max(idTerms.terms.length / 256, nameTerms.terms.length / 128); i ++) {
        jobs.push(options.lookup({ scope, kind: options.kind, ids: idTerms.terms.slice(i * 256, (i + 1) * 256),
          names: nameTerms.terms.slice(i * 128, (i + 1) * 128) }))
      }
      const results = await Promise.all(jobs)
      if (view !== editor || run !== generation || options.scope() !== scope || editor.compositionStarted)
        return
      const idResults = results.flatMap(result => result.ids)
      const nameResults = results.flatMap(result => result.names)
      const current = new Map(editor.state.field(field).map(binding => [binding.serial, binding]))
      const entries: Parameters<typeof present>[1][number][] = []
      const effects = []
      for (const [index, original] of identities.entries()) {
        const binding = current.get(original.serial)
        if (! binding)
          continue
        const target = idResults[idTerms.indexes[index]!]
        const accepted = target && binding.id && matching(target, binding.occurrence, options.kind, binding.id) ? target : null
        entries.push({ binding, target: accepted })
      }
      for (const [index, original] of names.entries()) {
        const binding = current.get(original.binding.serial)
        if (! binding)
          continue
        const candidates = nameResults[nameTerms.indexes[index]!]!.filter(target => matching(target, binding.occurrence, options.kind, original.ref))
        const target = candidates.length === 1 ? candidates[0] : undefined
        if (target && ! issue(target, binding.occurrence)) {
          // Continue to diagnose unmatched names, but don't replace an active query with an ID.
          if (inAddress(editor, binding) && completionStatus(editor.state))
            continue
          entries.push({ binding, target, display: original.ref })
        }
        else {
          const status = target ? issue(target, binding.occurrence)! : candidates.length ? 'ambiguous' : 'invalid'
          effects.push(setBinding.of({ ... binding, status }))
        }
      }
      if (effects.length)
        editor.dispatch({ effects, annotations: Transaction.addToHistory.of(false) })
      if (entries.length)
        present(editor, entries)
    }
    catch {
      if (view !== editor || run !== generation || options.scope() !== scope)
        return
      const failed = new Set(selected.map(item => item.serial))
      editor.dispatch({ effects: editor.state.field(field).filter(item => failed.has(item.serial)).map(item => setBinding.of({ ... item, status: 'offline' })), annotations: Transaction.addToHistory.of(false) })
    }
  }

  function schedule(refresh = false) {
    clearTimeout(timer)
    timer = setTimeout(() => void resolve(refresh), 170)
  }

  function load(editor: EditorView, source: string) {
    view = editor
    if (currentScope === options.scope() && source === lastSource)
      return false
    currentScope = options.scope()
    ++ generation
    lastSource = source
    const original = recoverLegacyReferences(source, options.kind)
    const text = original.replace(/\r\n?/gu, '\n')
    retainedLineEndings = text === original ? undefined : { original, normalized: text }
    const bindings = loadedBindings(text)
    const selection = editor.state.selection.main
    const replacement = editor.state.doc.toString() === text ? undefined : { from: 0, to: editor.state.doc.length, insert: text }
    editor.dispatch({ changes: replacement, effects: restoreState.of(bindings),
      selection: { anchor: Math.min(selection.anchor, text.length), head: Math.min(selection.head, text.length) },
      annotations: [referencePresentation.of(true), Transaction.addToHistory.of(false)] })
    schedule()
    return true
  }

  async function searchEntries(query: ReferenceEditorRequest['names'][number]) {
    const scope = options.scope()
    if (query.scheme !== options.kind || query.name.length > referenceLookupNameLimit)
      return []
    const result = await options.lookup({ scope, kind: options.kind, ids: [], names: [query] }).catch(() => null)
    if (! result || scope !== options.scope())
      return []
    return result.names.flat().filter(target => target.scheme === options.kind
      && (legal ? ! query.search || target.version !== undefined : target.id !== scope))
  }

  function decorationSet(state: EditorState) {
    const decorations: Range<Decoration>[] = []
    for (const { occurrence, status, detached } of state.field(field)) {
      const { from, to } = occurrence.value
      const scheme = referenceProtocol(occurrence.destination.trimStart())
      if (! scheme || detached || from >= to)
        continue
      const style = status === 'bound' ? ' cm-reference-resolved' : status === 'pending' ? '' : ' cm-reference-issue'
      decorations.push(Decoration.mark({ class: `cm-reference cm-reference-${scheme}${style}` }).range(from, to))
    }
    return Decoration.set(decorations, true)
  }

  const paths = hoverTooltip((editor, pos, side) => {
    const binding = editor.state.field(field).find(({ occurrence: { value } }) =>
      (pos > value.from || (pos === value.from && side >= 0)) && (pos < value.to || (pos === value.to && side <= 0)))
    if (! binding || binding.detached || binding.status !== 'bound' || ! binding.target || ! binding.id || ! parseIdReference(binding.occurrence.destination))
      return null
    const { from, to } = binding.occurrence.value
    const path = formatDisplayReference({ ... binding.id, name: binding.target.key ?? binding.target.name })
    return {
      pos: from, end: to, above: true,
      create() {
        const dom = document.createElement('div')
        dom.className = 'cm-reference-path'
        dom.textContent = path
        return { dom }
      },
    }
  }, { hoverTime: 300, hideOn: tr => tr.docChanged || tr.effects.some(effect => effect.is(restoreState) || effect.is(setBinding)) })

  function projectCopy(state: EditorState, range: { from: number, to: number }) {
    let text = ''
    let cursor = range.from
    const doc = state.doc.toString()
    const items: { id: string, from: number, to: number }[] = []
    for (const { occurrence, detached, pinned, id } of state.field(field)) {
      if (detached || occurrence.value.to <= range.from || occurrence.value.from >= range.to)
        continue
      // Preserve clipboard identity even before the first label lookup finishes.
      if (id && pinned && range.from <= occurrence.from && range.to >= occurrence.to) {
        text += state.sliceDoc(cursor, occurrence.from)
        const address = formatIdReference(id)
        const from = text.length
        text += encodeReferenceReplacement(doc, occurrence, address)
        items.push({ id: address, from, to: text.length })
        cursor = occurrence.to
        continue
      }
    }
    return { text: text + state.sliceDoc(cursor, range.to), items }
  }

  function clipboardText(text: string, state: EditorState) {
    const selected = state.selection.ranges.filter(range => ! range.empty)
    const ranges = selected.length ? selected : [... new Set(state.selection.ranges.map(range => state.doc.lineAt(range.from).number))].map(number => state.doc.line(number))
    if (ranges.map(range => state.sliceDoc(range.from, range.to)).join(state.lineBreak) !== text)
      return text
    return ranges.map(range => projectCopy(state, range).text).join(state.lineBreak)
  }

  function copy(event: ClipboardEvent, editor: EditorView, cut: boolean) {
    const { main, ranges } = editor.state.selection
    if (! event.clipboardData || main.empty || ranges.length !== 1 || (cut && editor.state.readOnly))
      return false
    if (! editor.state.field(field).some(({ occurrence }) => occurrence.value.from < main.to && occurrence.value.to > main.from))
      return false
    const { text, items: copied } = projectCopy(editor.state, main)
    event.clipboardData.setData('text/plain', text)
    if (copied.length)
      event.clipboardData.setData(clipboardType, JSON.stringify({ text, scope: options.scope(), items: copied }))
    event.preventDefault()
    if (cut)
      editor.dispatch(editor.state.replaceSelection(''), { userEvent: 'delete.cut' })
    return true
  }

  function paste(event: ClipboardEvent, editor: EditorView) {
    const raw = event.clipboardData?.getData(clipboardType)
    const text = event.clipboardData?.getData('text/plain').replace(/\r\n?/gu, '\n')
    const { main, ranges } = editor.state.selection
    if (! raw || ! text || editor.state.readOnly || ranges.length !== 1)
      return false
    try {
      const payload = JSON.parse(raw) as { text: string, scope: string | null, items: { id: string, from: number, to: number }[] }
      if (payload.text !== text || ! Array.isArray(payload.items))
        return false
      const copied = new Map(payload.items.map(item => [bindingKey(item), item.id]))
      const next = editor.state.sliceDoc(0, main.from) + text + editor.state.sliceDoc(main.to)
      const effects = scan(next, options.kind).occurrences.flatMap((occurrence) => {
        const address = copied.get(bindingKey({ from: occurrence.from - main.from, to: occurrence.to - main.from }))
        const id = address && parseIdReference(address)
        if (! id || ! allowsReferenceKind(options.kind, id.scheme) || referenceProtocol(occurrence.destination) !== id.scheme)
          return []
        const foreign = id.scheme === 'att' && payload.scope !== options.scope()
        return [setBinding.of({ occurrence, id: foreign ? undefined : id, pinned: true, status: foreign ? 'invalid' : 'pending', serial: ++ serial })]
      })
      event.preventDefault()
      editor.dispatch(editor.state.replaceSelection(text), { effects, userEvent: 'input.paste' })
      return true
    }
    catch {
      return false
    }
  }

  const extension: Extension = [field, theme, paths, EditorView.clipboardOutputFilter.of(clipboardText), invertedEffects.of((tr) => {
    return ! tr.annotation(referencePresentation) && (tr.docChanged || tr.effects.some(effect => effect.is(setBinding))) ? [restoreState.of(tr.startState.field(field))] : []
  }), ViewPlugin.fromClass(class {
    ranges
    interval: ReturnType<typeof setInterval>
    constructor(editor: EditorView) {
      view = editor
      this.ranges = decorationSet(editor.state)
      this.interval = setInterval(schedule, 15_000, true)
    }

    update(update: { state: EditorState, startState: EditorState, docChanged: boolean }) {
      if (update.docChanged || update.state.field(field) !== update.startState.field(field)) {
        this.ranges = decorationSet(update.state)
      }
    }

    destroy() {
      view = undefined
      ++ generation
      clearInterval(this.interval)
      clearTimeout(timer)
    }
  }, { decorations: plugin => plugin.ranges }), EditorView.updateListener.of((update) => {
    if (update.docChanged) {
      const input = update.transactions.some(tr => tr.docChanged && ! tr.annotation(referencePresentation)
        && ! tr.isUserEvent('undo') && ! tr.isUserEvent('redo') && tr.annotation(Transaction.addToHistory) !== false)
      pendingEdit = new Set(input ? update.state.field(field).filter(binding => binding.status === 'pending').map(binding => binding.serial) : [])
    }
    const closed = completionStatus(update.startState) && ! completionStatus(update.state)
    if ((update.selectionSet || closed) && ! update.docChanged && update.state.field(field).some(binding => ! binding.pinned && binding.status === 'pending'))
      schedule()
    if (update.transactions.some(tr => tr.docChanged && ! tr.annotation(referencePresentation)))
      retainedLineEndings = undefined
    if (update.docChanged || update.state.field(field) !== update.startState.field(field)) {
      notify(update.state)
      if (update.docChanged || update.state.field(field).some(binding => binding.status === 'pending'))
        schedule()
    }
  }), EditorView.domEventHandlers({
    focus: () => { schedule(true) },
    blur: () => { schedule(true) },
    compositionend: () => { schedule() },
    copy: (event, editor) => copy(event, editor, false),
    cut: (event, editor) => copy(event, editor, true),
    paste,
    click(event, editor) {
      if (! (event.ctrlKey || event.metaKey))
        return false
      const pos = editor.posAtCoords(event)
      const target = pos === null ? undefined : editor.state.field(field).find(item => ! item.detached && item.status === 'bound' && pos >= item.occurrence.from && pos < item.occurrence.to)?.target
      if (! target?.url)
        return false
      window.open(target.url, '_blank', 'noopener')
      return true
    },
  })]
  return { extension, load, snapshot, searchEntries, refresh: () => schedule(true) }
}
