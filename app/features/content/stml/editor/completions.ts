// Archive completion sources and shared business presentation for the editor menu.
import type { Completion } from '@codemirror/autocomplete'
import type { EditorState } from '@codemirror/state'
import type { Tooltip } from '@codemirror/view'
import type { ContentAttachment, ContentStorySummary, ContentWorkspaceNode } from '@shared/types/content'
import type { ResourceCompletionContext, StmlEditorOptions, StmlResourceOption } from '@stupig/stml/editor'
import type { ReferenceEditorRequest, ReferenceEditorTarget } from '@stupig/stml/reference-editor-types'
import type { ContentItemPresentation } from '~/features/content/attachments/presentation'
import { closeCompletion, completionStatus, startCompletion } from '@codemirror/autocomplete'
import { Prec, StateEffect, StateField } from '@codemirror/state'
import { EditorView, keymap, showTooltip } from '@codemirror/view'
import { content_name_key } from '@shared/content-reference'
import { attachment_base_name, attachment_folder_of, compare_attachment_items } from '@shared/content/attachment-path'
import { editorKind, stmlReferenceCompletionContext } from '@stupig/stml/editor'
import { allowsReferenceKind, coverAccessProblem, formatIdReference, parseDisplayReference, referenceProtocol, validReferenceId } from '@stupig/stml/id-references'
import { archiveSpecialLabels } from '@stupig/stml/labels'
import { formatArchiveReference } from '@stupig/stml/references'
import { attachment_id_url } from '~/features/content/attachments/drag'
import { attachment_item_presentation, draft_unused_attachment_label, folder_item_presentation, system_folder_badge_class, system_folder_badges, unused_attachment_class, unused_attachment_icon } from '~/features/content/attachments/presentation'
import { file_icon_names } from '~/features/content/attachments/rules'

interface ReferenceCompletion extends Completion {
  presentation: ContentItemPresentation
  attachment_key?: string
  system_node?: ContentWorkspaceNode
}

export type CompletionSourceFailure = 'load' | 'refresh'

export interface EditorCompletionSources {
  search_entries?: (query: ReferenceEditorRequest['names'][number]) => Promise<ReferenceEditorTarget[]>
  stories: () => ContentStorySummary[]
  story_id: () => number | null
  attachments: () => ContentAttachment[]
  /** Folder paths in scope, so a folder shorthand can be completed too. */
  folders: () => string[]
  system_folders?: () => ContentWorkspaceNode[]
  stories_failure?: () => CompletionSourceFailure | undefined
  attachments_failure?: () => CompletionSourceFailure | undefined
  referenced_paths?: () => ReadonlySet<string> | null
}

const story_section = { name: '蠢猪档案', rank: 0 }
const attachment_section = { name: '附件', rank: 1 }
const legal_section = { name: '协议与政策', rank: 2 }
const protocol_section = { name: '可用协议', rank: - 1 }
const protocols = ([
  { scheme: 'story', detail: story_section.name },
  { scheme: 'att', detail: attachment_section.name },
  { scheme: 'legal', detail: legal_section.name },
] as const).map(({ scheme, detail }) => {
  const src = `${scheme}://`
  return { scheme, src, label: src, detail, type: 'protocol', section: protocol_section, directory: true }
})

export function compare_reference_completions(left: Completion, right: Completion) {
  const a = (left as Partial<ReferenceCompletion>).system_node
  const b = (right as Partial<ReferenceCompletion>).system_node
  if (a && b)
    return (a.frozen_at_version ?? Infinity) - (b.frozen_at_version ?? Infinity)
  if (left.section === attachment_section && right.section === attachment_section)
    return compare_attachment_items({ name: left.displayLabel ?? left.label, is_folder: left.type === 'folder' }, { name: right.displayLabel ?? right.label, is_folder: right.type === 'folder' })
  return (left.sortText ?? left.label).localeCompare(right.sortText ?? right.label)
}

// Custom completion types render a lucide icon in the list (including
// `keyword`, replacing CodeMirror's built-in glyph). The iconify classes must
// be preloaded by the component so the injected spans display.
const completion_icon_by_type: Record<string, string> = {
  protocol: 'lucide:link',
  story: 'lucide:book-open',
  legal: 'lucide:scroll-text',
  file: 'lucide:file',
  image: 'lucide:image',
  folder: 'lucide:folder',
  keyword: 'lucide:tag',
  tag: 'lucide:code-xml',
  property: 'lucide:sliders-horizontal',
  warning: 'lucide:triangle-alert',
}
export const completion_icon_names = [... new Set([
  ... Object.values(completion_icon_by_type),
  ... file_icon_names,
  'lucide:chevron-right',
  ... Object.values(system_folder_badges).map(badge => badge.icon),
  unused_attachment_icon,
])]

// Injects the type icon into an autocomplete option. The span keeps its width
// for a type with no icon, so every label starts at the same x.
function completion_icon_renderer(completion: Completion): Node {
  const presentation = (completion as Partial<ReferenceCompletion>).presentation
  const icon = presentation?.icon ?? (completion.type ? completion_icon_by_type[completion.type] : undefined)
  const icon_class = presentation ? 'content-item-icon' : 'completion-type-icon'
  const span = document.createElement('span')
  span.className = icon ? `${icon_class} iconify i-${icon}` : icon_class
  span.setAttribute('aria-hidden', 'true')
  return span
}

function update_unused_marker(marker: HTMLElement, referenced_paths: ReadonlySet<string> | null) {
  marker.hidden = referenced_paths === null || referenced_paths.has(marker.dataset.attachmentUsageKey!)
}

export function refresh_completion_usage(view: EditorView, referenced_paths: ReadonlySet<string> | null) {
  for (const marker of view.dom.querySelectorAll<HTMLElement>('[data-attachment-usage-key]'))
    update_unused_marker(marker, referenced_paths)
}

function render_attachment_status(completion: Completion, referenced_paths: ReadonlySet<string> | null) {
  const system = (completion as Partial<ReferenceCompletion>).system_node?.system_folder
  if (system) {
    const badge = system_folder_badges[system]
    const marker = document.createElement('span')
    marker.className = system_folder_badge_class
    const icon = marker.appendChild(document.createElement('span'))
    icon.className = `iconify i-${badge.icon}`
    icon.setAttribute('aria-hidden', 'true')
    marker.append(badge.label)
    return marker
  }
  const key = (completion as Partial<ReferenceCompletion>).attachment_key
  if (key === undefined)
    return null
  const marker = document.createElement('span')
  marker.dataset.attachmentUsageKey = key
  marker.className = unused_attachment_class
  marker.title = draft_unused_attachment_label
  marker.setAttribute('role', 'img')
  marker.setAttribute('aria-label', draft_unused_attachment_label)
  const icon = marker.appendChild(document.createElement('span'))
  icon.className = `iconify i-${unused_attachment_icon}`
  icon.setAttribute('aria-hidden', 'true')
  update_unused_marker(marker, referenced_paths)
  return marker
}

const completion_sources_changed = StateEffect.define<null>()
const completion_status_focus = StateEffect.define<boolean>()
const completion_status_dismissed = StateEffect.define<boolean>()

interface CompletionSourceStatus {
  focused: boolean
  dismissed: boolean
  message: string
  tooltip: Tooltip | null
}

function completion_source_status(sources: EditorCompletionSources, messages: (state: EditorState, sources: EditorCompletionSources) => string[]) {
  const field = StateField.define<CompletionSourceStatus>({
    create: () => ({ focused: false, dismissed: false, message: '', tooltip: null }),
    update(value, transaction) {
      let { focused, dismissed } = value
      if (transaction.docChanged || transaction.selection)
        dismissed = false
      for (const effect of transaction.effects) {
        if (effect.is(completion_status_focus)) {
          focused = effect.value
          if (focused)
            dismissed = false
        }
        else if (effect.is(completion_status_dismissed)) {
          dismissed = effect.value
        }
      }
      const message = messages(transaction.state, sources).join('\n')
      if (message !== value.message)
        dismissed = false
      const pos = transaction.state.selection.main.head
      const visible = focused && ! dismissed && ! transaction.state.readOnly && Boolean(message)
      if (focused === value.focused && dismissed === value.dismissed && message === value.message
        && (visible ? value.tooltip?.pos === pos : value.tooltip === null)) {
        return value
      }
      const tooltip: Tooltip | null = visible
        ? {
            pos,
            above: true,
            create: () => {
              const dom = document.createElement('div')
              dom.className = 'cm-completion-source-status'
              dom.setAttribute('role', 'status')
              dom.textContent = message
              return { dom }
            },
          }
        : null
      return { focused, dismissed, message, tooltip }
    },
    provide: value => showTooltip.from(value, state => state.tooltip),
  })
  const start = (view: EditorView) => {
    view.dispatch({ effects: completion_status_dismissed.of(false) })
    return startCompletion(view)
  }
  return [
    field,
    EditorView.focusChangeEffect.of((_state, focused) => completion_status_focus.of(focused)),
    Prec.highest(keymap.of([
      { key: 'Alt-/', run: start, preventDefault: true },
      { key: 'Escape', run: (view) => {
        if (! view.state.field(field).tooltip)
          return false
        view.dispatch({ effects: completion_status_dismissed.of(true) })
        closeCompletion(view)
        return true
      } },
    ])),
  ]
}

/** Recompute status from the current source state, retaining dismissed/no-match behavior. */
export function refresh_completion_sources(view: EditorView) {
  const open = completionStatus(view.state) !== null
  view.dispatch({ effects: completion_sources_changed.of(null) })
  if (open)
    startCompletion(view)
}

function completion_menu(sources: EditorCompletionSources): NonNullable<StmlEditorOptions['completion']>['menu'] {
  return {
    compareCompletions: compare_reference_completions,
    // The library's own icon renderer renders a `cm-completionIcon-<type>`
    // element for every option, and only known type names get a glyph through
    // its stylesheet — for the rest it is an empty box that still takes
    // `0.8em + 0.6em`, which indented exactly the types missing from a CSS
    // hide-list (the private attachments sat right of the public ones).
    // Ours replaces it outright, so the label column is flush for every type.
    icons: false,
    optionClass: (completion) => {
      if (completion.type === 'legal')
        return 'content-item'
      const presentation = (completion as Partial<ReferenceCompletion>).presentation
      return presentation ? `content-item content-item-${presentation.tone}` : ''
    },
    addToOptions: [{
      render: completion_icon_renderer,
      position: 20,
    }, {
      render: completion => render_attachment_status(completion, sources.referenced_paths?.() ?? null),
      position: 90,
    }],
  }
}

function html_completion_source_messages(state: EditorState, sources: EditorCompletionSources) {
  const stories_failure = sources.stories_failure?.()
  const attachments_failure = sources.attachments_failure?.()
  if (! stories_failure && ! attachments_failure)
    return []
  const completion = stmlReferenceCompletionContext(state)
  if (! completion)
    return []
  const messages: string[] = []
  const label = completion.mode === 'label'
  const include = label ? { stories: ! completion.query.startsWith('/'), attachments: false } : html_completion_sources(completion)
  if (include.stories && stories_failure)
    messages.push(stories_failure === 'refresh' ? '档案列表更新失败' : '档案来源暂不可用')
  if (include.attachments && attachments_failure)
    messages.push(attachments_failure === 'refresh' ? '附件列表更新失败' : '附件来源暂不可用')
  return messages
}

function html_completion_sources({ mode, tag, query, fullValue = query, context }: ResourceCompletionContext) {
  const images = mode === 'cover'
  const kind = editorKind(context.state)
  const entry = mode === 'insert' || tag === 'link-card' || tag === 'content-card'
  const supported = {
    story: entry && allowsReferenceKind(kind, 'story'),
    legal: entry && allowsReferenceKind(kind, 'legal'),
    att: tag !== 'iframe-card' && tag !== 'content-card',
  }
  // An ID is a finished address. Reopen its scheme at the root, regardless of caret position.
  const id = /^[a-z]+-id:\/\//iu.exec(fullValue)
  const address = id ?? /^[a-z]+:\/\//iu.exec(query)
  const scheme = address && referenceProtocol(address[0])
  const path = id ? '' : query.slice(address?.[0].length ?? 0)
  const version = scheme === 'legal' && supported.legal ? /^([^/]+)\/(\d*|[a-z]+)$/u.exec(path) : null
  return {
    protocols: address
      ? []
      : protocols.filter(({ scheme, src }) => supported[scheme] && (src.startsWith(query) || `${scheme}-id://`.startsWith(query))),
    path,
    stories: scheme === 'story' && supported.story && ! path.includes('/'),
    legal: scheme === 'legal' && supported.legal && ! path.includes('/'),
    version: version ? { entry: version[1]!, prefix: version[2]! } : undefined,
    attachments: scheme === 'att' && supported.att,
    images,
  }
}

const legal_option = { kind: 'legal', type: 'legal', section: legal_section } as const

export function create_stml_completion(sources: EditorCompletionSources) {
  const resources = async (context: ResourceCompletionContext) => {
    const include = html_completion_sources(context)
    if (include.version) {
      const { entry, prefix } = include.version
      // When a path was typed by hand, recover the selected policy by its unique key.
      let id = context.entryId
      if (! id) {
        const reference = parseDisplayReference(`legal://${entry}/latest`)
        if (! reference)
          return []
        const entries = await sources.search_entries?.(reference) ?? []
        id = entries.find(item => item.scheme === 'legal' && item.key === reference.name)?.id
      }
      if (! id || ! validReferenceId(id))
        return []
      const versions = (await sources.search_entries?.({ scheme: 'legal', name: '', search: true, entryId: id }) ?? [])
        .filter(item => item.scheme === 'legal' && item.id === id && item.version)
      const current = versions.find(item => item.current) ?? versions[0]
      const choices = versions.filter(item => String(item.version).startsWith(prefix))
        .map(item => ({
          ... legal_option, src: formatIdReference({ ... item, suffix: '' }), label: item.name, detail: `第 ${item.version} 版`,
        }))
      if (current && 'latest'.startsWith(prefix)) {
        choices.unshift({
          ... legal_option, src: formatIdReference({ scheme: 'legal', id, latest: true, suffix: '' }), label: current.name, detail: '最新版',
        })
      }
      return choices
    }
    if (include.protocols.length)
      return include.protocols
    const { path } = include
    const options: (StmlResourceOption & Partial<Pick<ReferenceCompletion, 'presentation' | 'attachment_key' | 'system_node'>>)[] = []
    if (include.stories || include.legal) {
      const name = parseDisplayReference(context.query)?.name ?? path
      const entries = await sources.search_entries?.({ scheme: include.stories ? 'story' : 'legal', name, search: true }) ?? []
      // Keep cached stories available beyond the search limit and during a failed refresh.
      if (include.stories) {
        const seen = new Set(entries.filter(item => item.scheme === 'story').map(item => item.id))
        const key = content_name_key(name)
        for (const story of sources.stories()) {
          if (! seen.has(String(story.id)) && content_name_key(story.title).includes(key))
            entries.push({ scheme: 'story', id: String(story.id), name: story.title })
        }
      }
      for (const target of entries) {
        if (target.scheme === 'legal' && include.legal && target.key) {
          options.push({
            ... legal_option, src: `legal://${target.key}/`, entryId: target.id,
            label: target.name, detail: target.key, directory: true,
          })
        }
        else if (target.scheme === 'story' && include.stories && target.id !== String(sources.story_id())) {
          options.push({
            src: formatIdReference({ scheme: 'story', id: target.id, suffix: '' }),
            label: target.name, type: 'story',
            kind: 'story', section: story_section, presentation: { icon: 'lucide:book-open', tone: 'muted' },
          })
        }
      }
    }
    if (include.attachments && ! path.startsWith('/') && ! path.includes('//')) {
      const parent = content_name_key(attachment_folder_of(path) ?? '')
      const basename = content_name_key(attachment_base_name(path))
      const in_parent = (name: string) => content_name_key(attachment_folder_of(name) ?? '') === parent
        && content_name_key(attachment_base_name(name)).includes(basename)
      const attachments: typeof options = []
      const roots = new Map(sources.system_folders?.().map(node => [node.path, node]))
      for (const folder of [... roots.keys(), ... sources.folders()].filter(in_parent)) {
        const address = formatArchiveReference('att', folder)
        if (address) {
          const label = attachment_base_name(folder)
          attachments.push({
            src: address, label, displayLabel: label, kind: 'file', type: 'folder', directory: true, section: attachment_section,
            ... (roots.has(folder) ? { system_node: roots.get(folder) } : { attachment_key: content_name_key(folder) }),
            presentation: folder_item_presentation(),
          })
        }
      }
      for (const attachment of sources.attachments()) {
        const { file_name, is_image } = attachment
        if ((include.images && ! is_image) || (context.mode === 'cover' && coverAccessProblem(attachment.is_private, attachment.original_only)))
          continue
        const id = attachment.reference_id ?? attachment.id
        const src = in_parent(file_name) && (id === undefined ? formatArchiveReference('att', file_name) : attachment_id_url(id))
        if (src) {
          const label = attachment_base_name(file_name)
          attachments.push({
            src, label, displayLabel: label, kind: is_image ? 'image' : 'file', type: is_image ? 'image' : 'file', section: attachment_section,
            attachment_key: content_name_key(file_name), presentation: attachment_item_presentation(attachment),
          })
        }
      }
      options.push(... attachments.sort(compare_reference_completions))
    }
    return options
  }
  const completion: StmlEditorOptions['completion'] = {
    resources,
    labels: ({ query }) => {
      if (query.startsWith('/'))
        return archiveSpecialLabels.map(label => ({ label, type: 'keyword' }))
      const labels = new Set(sources.stories().filter(story => story.id !== sources.story_id())
        .flatMap(story => story.labels.filter(label => ! label.startsWith('#'))))
      return [... labels].sort((a, b) => a.localeCompare(b, 'zh-CN')).map(label => ({ label, type: 'keyword' }))
    },
    menu: completion_menu(sources),
  }
  return { completion, status: completion_source_status(sources, html_completion_source_messages) }
}
