import type { Range } from '@codemirror/state'
import type { DecorationSet, ViewUpdate } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import { Decoration, EditorView, ViewPlugin } from '@codemirror/view'
import { getStyleTags } from '@lezer/highlight'
import { containerMarkTags, readHtmlTag } from './syntax.ts'

const goodMark = Decoration.mark({ class: 'cm-content-tag-good' })
const carouselMark = Decoration.mark({ class: 'cm-content-tag-carousel' })

function containerMarks(view: EditorView) {
  const tree = syntaxTree(view.state)
  const marks: Range<Decoration>[] = []
  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from,
      to,
      enter(node) {
        if (node.name !== 'WrapperMark' && node.name !== 'HTMLTag')
          return
        const tag = getStyleTags(node.node)?.tags[0]
        if (tag !== containerMarkTags.good && tag !== containerMarkTags.carousel && tag !== containerMarkTags.candidate)
          return
        const markup = view.state.sliceDoc(node.from, node.to)
        const mark = /^<\/?good\s*>$/iu.test(markup)
          ? goodMark
          : readHtmlTag(markup, 0)?.name === 'carousel' ? carouselMark : undefined
        const start = Math.max(from, node.from)
        const end = Math.min(to, node.to)
        if (mark && end > start)
          marks.push(mark.range(start, end))
      },
    })
  }
  return Decoration.set(marks, true)
}

const containerMarkers = ViewPlugin.fromClass(class {
  decorations: DecorationSet

  constructor(view: EditorView) {
    this.decorations = containerMarks(view)
  }

  update(update: ViewUpdate) {
    if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state))
      this.decorations = containerMarks(update.view)
  }
}, { decorations: plugin => plugin.decorations })

export const containerHighlighting = [
  containerMarkers,
  EditorView.baseTheme({
    '.cm-content-tag-good, .cm-content-tag-carousel': { borderRadius: '3px', fontWeight: '600' },
    '&light .cm-content-tag-good': { backgroundColor: 'rgba(251, 191, 36, 0.22)' },
    '&light .cm-content-tag-good, &light .cm-content-tag-good span': { color: '#92400e' },
    '&light .cm-content-tag-carousel': { backgroundColor: 'rgba(167, 139, 250, 0.22)' },
    '&light .cm-content-tag-carousel, &light .cm-content-tag-carousel span': { color: '#5b21b6' },
    '&dark .cm-content-tag-good': { backgroundColor: 'rgba(251, 191, 36, 0.19)' },
    '&dark .cm-content-tag-good, &dark .cm-content-tag-good span': { color: '#fcd34d' },
    '&dark .cm-content-tag-carousel': { backgroundColor: 'rgba(167, 139, 250, 0.22)' },
    '&dark .cm-content-tag-carousel, &dark .cm-content-tag-carousel span': { color: '#ddd6fe' },
  }),
]
