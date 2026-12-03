import type { Completion, CompletionContext } from '@codemirror/autocomplete'
import type { EditorCompletionOptions, MarkdownCompletionSource } from './editor.ts'

type DemoCompletionType = 'archive' | 'file' | 'image' | 'video' | 'carousel' | 'private'

interface DemoTarget {
  label: string
  destination: string
  detail: string
  type: DemoCompletionType
  image?: boolean
}

export const demoTargets: readonly DemoTarget[] = [
  { label: '场地图', destination: 'att://场地.png', detail: '图片附件', type: 'image', image: true },
  { label: '规则', destination: 'att://规则.txt', detail: '文本附件', type: 'file' },
  { label: '比赛档案', destination: 'content://比赛档案', detail: '档案', type: 'archive' },
  { label: 'B 站播放器', destination: 'iframe://player.bilibili.com/player.html', detail: '图片语法', type: 'video', image: true },
  { label: '复盘图', destination: 'att://复盘.png', detail: '图片附件', type: 'image', image: true },
]

const archiveSection = { name: '档案', rank: 0 }
const attachmentSection = { name: '附件', rank: 1 }
const videoSection = { name: '视频', rank: 2 }
const syntaxSection = { name: '档案语法', rank: 3 }

const addressSections = {
  'att:': attachmentSection,
  'content:': archiveSection,
  'iframe:': videoSection,
}

const presentation: Record<DemoCompletionType, { section: typeof archiveSection, path: string, badge?: string }> = {
  archive: { section: archiveSection, path: 'M12 7C9 4 6 4 3 5v14c3-1 6-1 9 2m0-14c3-3 6-3 9-2v14c-3-1-6-1-9 2m0-14v14' },
  file: { section: attachmentSection, path: 'M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6' },
  image: { section: attachmentSection, path: 'M3 4h18v16H3zM3 16l5-5 4 4 3-3 6 6M16 8h.01' },
  video: { section: videoSection, path: 'M3 5h18v14H3zM10 9l5 3-5 3z', badge: '嵌入' },
  carousel: { section: syntaxSection, path: 'M7 5h10v14H7zM3 8v8m18-8v8' },
  private: { section: syntaxSection, path: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 4v3', badge: '机密' },
}

const containers: Completion[] = ([
  { name: 'carousel', detail: '轮播容器', type: 'carousel' },
  { name: 'good', detail: '机密容器', type: 'private' },
] as const).map(({ name, detail, type }) => ({
  label: `<${name}>`,
  type,
  detail,
  section: presentation[type].section,
  apply(view, _completion, from, to) {
    const opening = `<${name}>\n`
    view.dispatch({ changes: { from, to, insert: `${opening}\n</${name}>` }, selection: { anchor: from + opening.length }, userEvent: 'input.complete' })
  },
}))

function normalizeQuery(value: string) {
  return value.normalize('NFC').toLowerCase()
}

function matchesTarget(target: DemoTarget, query: string) {
  return normalizeQuery(target.destination).includes(query) || normalizeQuery(target.label).includes(query)
}

function addressMatches(image: boolean, prefix: string, explicit: boolean) {
  const query = normalizeQuery(prefix)
  const scheme = (Object.keys(addressSections) as (keyof typeof addressSections)[]).find(key => query.startsWith(key))
  const section = scheme && addressSections[scheme]
  const compatible = demoTargets.filter(target => image ? target.image : target.type !== 'video')
  const scoped = scheme ? compatible.filter(target => normalizeQuery(target.destination).startsWith(scheme)) : compatible
  const matches = scoped.filter(target => matchesTarget(target, query))
  const targets = explicit
    ? [... matches, ... compatible.filter(target => ! matches.includes(target))]
    : matches.length || ! scheme ? matches : scoped
  return { targets, section }
}

function resourceCompletions(query = ''): Completion[] {
  return demoTargets.filter(target => matchesTarget(target, query)).map(target => ({
    label: `@${target.label}`,
    type: target.type,
    detail: target.detail,
    section: presentation[target.type].section,
    apply: `${target.image ? '!' : ''}[](${target.destination})`,
  }))
}

function matchShortcut(context: CompletionContext) {
  const shortcut = context.matchBefore(/@[\p{L}\p{N}_./-]*$/u)
  if (shortcut && (shortcut.from === context.state.doc.lineAt(context.pos).from
    || /[\s，。！？：]/u.test(context.state.sliceDoc(shortcut.from - 1, shortcut.from)))) {
    return shortcut
  }
}

const complete: MarkdownCompletionSource = (context, syntax) => {
  if (syntax.kind === 'literal')
    return null
  if (syntax.kind === 'destination') {
    const { from, to, prefix, referenceKind, missingAngle, missingParen } = syntax
    const closingAngle = missingParen && ! missingAngle
      && context.state.sliceDoc(from - 1, from) === '<'
      && context.state.sliceDoc(to, to + 1) === '>'
    const suffix = `${missingAngle || closingAngle ? '>' : ''}${missingParen ? ')' : ''}`
    const { targets, section } = addressMatches(referenceKind === 'image', prefix, context.explicit)
    const preferredSection = section ? { ... section, rank: - 1 } : undefined
    return {
      from,
      to: closingAngle ? to + 1 : to,
      filter: false,
      options: targets.map((target) => {
        const targetSection = presentation[target.type].section
        return {
          label: target.destination,
          displayLabel: target.label,
          detail: target.detail,
          type: target.type,
          section: targetSection === section ? preferredSection : targetSection,
          apply: target.destination + suffix,
        }
      }),
    }
  }

  const tag = context.matchBefore(/<[a-z]*$/i)
  if (tag)
    return { from: tag.from, options: containers }

  const shortcut = matchShortcut(context)
  if (shortcut) {
    return {
      from: shortcut.from,
      filter: false,
      options: resourceCompletions(normalizeQuery(shortcut.text.slice(1))),
    }
  }
  return context.explicit ? { from: context.pos, filter: false, options: [... resourceCompletions(), ... containers] } : null
}

function itemPresentation({ type }: Completion) {
  return type && Object.hasOwn(presentation, type) ? presentation[type as DemoCompletionType] : undefined
}

const iconNamespace = 'http://www.w3.org/2000/svg'

export const demoCompletion: EditorCompletionOptions = {
  sources: [complete],
  shouldResume(context, syntax) {
    if (syntax.kind === 'destination') {
      const { prefix, referenceKind } = syntax
      const image = referenceKind === 'image'
      const query = normalizeQuery(prefix)
      return query.startsWith('att:') || (image ? query.startsWith('iframe:') : query.startsWith('content:'))
        || demoTargets.some(target => (image ? target.image : target.type !== 'video') && matchesTarget(target, query))
    }
    return syntax.kind === 'text' && Boolean(context.matchBefore(/<[a-z]*$/i) || matchShortcut(context))
  },
  menu: {
    icons: false,
    tooltipClass: () => 'demo-completion-menu',
    optionClass: completion => itemPresentation(completion) ? `demo-completion-item demo-completion-${completion.type}` : '',
    addToOptions: [
      {
        position: 20,
        render(completion, _state, view) {
          const item = itemPresentation(completion)
          if (! item)
            return null
          const document = view.dom.ownerDocument
          const icon = document.createElementNS(iconNamespace, 'svg')
          icon.setAttribute('viewBox', '0 0 24 24')
          icon.setAttribute('class', 'demo-completion-icon')
          icon.setAttribute('aria-hidden', 'true')
          const path = document.createElementNS(iconNamespace, 'path')
          path.setAttribute('d', item.path)
          icon.append(path)
          return icon
        },
      },
      {
        position: 90,
        render(completion, _state, view) {
          const item = itemPresentation(completion)
          if (! item?.badge)
            return null
          const badge = view.dom.ownerDocument.createElement('span')
          badge.className = 'demo-completion-badge'
          badge.textContent = item.badge
          return badge
        },
      },
    ],
  },
}
