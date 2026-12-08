// Archive completion sources and shared business presentation for the editor menu.
import type { Completion } from '@codemirror/autocomplete'
import type { EditorState } from '@codemirror/state'
import type { Tooltip } from '@codemirror/view'
import type { ContentStoryAttachment, ContentStorySummary } from '@shared/types/content'
import type { ResourceCompletionContext, StoryHtmlEditorOptions, StoryHtmlResourceOption } from '@stupig/stml/editor'
import type { ContentItemPresentation } from '~/features/content/attachments/presentation'
import { closeCompletion, completionStatus, startCompletion } from '@codemirror/autocomplete'
import { Prec, StateEffect, StateField } from '@codemirror/state'
import { EditorView, keymap, showTooltip } from '@codemirror/view'
import { attachment_base_name, attachment_folder_of, compare_attachment_items } from '@shared/content-markdown'
import { content_name_key } from '@shared/content-reference'
import { storyHtmlReferenceCompletionContext } from '@stupig/stml/editor'
import { archiveSpecialLabels } from '@stupig/stml/labels'
import { archiveProtocol, formatArchiveReference } from '@stupig/stml/references'
import { attachment_item_presentation, draft_unused_attachment_label, folder_item_presentation, unused_attachment_class, unused_attachment_icon } from '~/features/content/attachments/presentation'
import { file_icon_names } from '~/features/content/attachments/rules'

interface ReferenceCompletion extends Completion {
  presentation: ContentItemPresentation
  attachment_key?: string
}

export type CompletionSourceFailure = 'load' | 'refresh'

export interface EditorCompletionSources {
  stories: () => ContentStorySummary[]
  story_id: () => number | null
  attachments: () => ContentStoryAttachment[]
  /** Folder paths in scope, so a folder shorthand can be completed too. */
  folders: () => string[]
  stories_failure?: () => CompletionSourceFailure | undefined
  attachments_failure?: () => CompletionSourceFailure | undefined
  referenced_paths?: () => ReadonlySet<string> | null
}

const story_section = { name: '蠢猪档案', rank: 0 }
const attachment_section = { name: '附件', rank: 1 }

export function compare_reference_completions(left: Completion, right: Completion) {
  if (left.section === attachment_section && right.section === attachment_section)
    return compare_attachment_items({ name: left.displayLabel ?? left.label, is_folder: left.type === 'folder' }, { name: right.displayLabel ?? right.label, is_folder: right.type === 'folder' })
  return (left.sortText ?? left.label).localeCompare(right.sortText ?? right.label)
}

// Custom completion types render a lucide icon in the list (including
// `keyword`, replacing CodeMirror's built-in glyph). The iconify classes must
// be preloaded by the component so the injected spans display.
const completion_icon_by_type: Record<string, string> = {
  story: 'lucide:book-open',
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

function render_unused_marker(completion: Completion, referenced_paths: ReadonlySet<string> | null) {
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

function completion_menu(sources: EditorCompletionSources): NonNullable<StoryHtmlEditorOptions['completion']>['menu'] {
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
      const presentation = (completion as Partial<ReferenceCompletion>).presentation
      return presentation ? `content-item content-item-${presentation.tone}` : ''
    },
    addToOptions: [{
      render: completion_icon_renderer,
      position: 20,
    }, {
      render: completion => sources.referenced_paths ? render_unused_marker(completion, sources.referenced_paths()) : null,
      position: 90,
    }],
  }
}

function html_completion_source_messages(state: EditorState, sources: EditorCompletionSources) {
  const stories_failure = sources.stories_failure?.()
  const attachments_failure = sources.attachments_failure?.()
  if (! stories_failure && ! attachments_failure)
    return []
  const completion = storyHtmlReferenceCompletionContext(state)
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

function html_completion_sources({ mode, tag, query }: ResourceCompletionContext) {
  const scheme = archiveProtocol(query)
  const images = mode === 'cover'
  const media = tag === 'file-card' || tag === 'image-card'
  const player = tag === 'iframe-card'
  const story = tag === 'story-card'
  return {
    stories: ! player && ! images && ! media && (story || scheme !== 'att'),
    attachments: ! player && ! story && scheme !== 'content',
    images,
  }
}

export function create_story_html_completion(sources: EditorCompletionSources) {
  const resources = (context: ResourceCompletionContext) => {
    const include = html_completion_sources(context)
    const path = context.query.replace(/^(?:att|content):(?:\/\/)?/iu, '')
    const query = content_name_key(path)
    const matches = (name: string) => content_name_key(name).includes(query)
    const options: (StoryHtmlResourceOption & Pick<ReferenceCompletion, 'presentation' | 'attachment_key'>)[] = []
    if (include.stories) {
      for (const story of sources.stories()) {
        const src = story.id !== sources.story_id() && matches(story.title) && formatArchiveReference('content', story.title)
        if (src) {
          options.push({
            src, label: story.title, kind: 'story', type: 'story', section: story_section,
            presentation: { icon: 'lucide:book-open', tone: 'muted' },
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
      for (const folder of sources.folders()) {
        const src = in_parent(folder) && formatArchiveReference('att', folder)
        if (src) {
          const label = attachment_base_name(folder)
          attachments.push({
            src, label, displayLabel: label, kind: 'file', type: 'folder', directory: true, section: attachment_section,
            attachment_key: content_name_key(folder), presentation: folder_item_presentation(),
          })
        }
      }
      for (const attachment of sources.attachments()) {
        const { file_name, is_image } = attachment
        if ((include.images && ! is_image) || (context.mode === 'cover' && attachment.is_private))
          continue
        const src = in_parent(file_name) && formatArchiveReference('att', file_name)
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
  const completion: StoryHtmlEditorOptions['completion'] = {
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
