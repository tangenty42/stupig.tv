import type { CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import { pickedCompletion } from '@codemirror/autocomplete'
import { isolateHistory } from '@codemirror/commands'

const blockChoices = {
  '- ': { label: '无序列表', container: 'ul', child: 'li' },
  '1. ': { label: '有序列表', container: 'ol', child: 'li' },
  '> ': { label: '引用', container: 'blockquote', child: 'p' },
} as const

export function indentedBlock(lineBreak: string, indent: string, opening: string, closing: string, childOpening = '', childClosing = '') {
  return {
    open: `${opening}${lineBreak}${indent}  ${childOpening}`,
    close: `${childClosing}${lineBreak}${indent}${closing}`,
  }
}

export function blockCompletion(context: CompletionContext, paragraphAllowed: boolean): CompletionResult | null {
  const { state, pos } = context
  if (! paragraphAllowed || state.selection.ranges.length !== 1 || ! state.selection.main.empty)
    return null

  const line = state.doc.lineAt(pos)
  const match = pos === line.to && /^([\t ]*)(- |1\. |> |(#{1,6}) ?)$/u.exec(line.text)
  if (! match)
    return null

  const indent = match[1]!
  const trigger = match[2]!
  const level = match[3]?.length
  const { label, container, child } = level
    ? { label: `${level} 级标题`, container: `h${level}`, child: undefined }
    : blockChoices[trigger as keyof typeof blockChoices]
  const opening = `<${container}>`
  const closing = `</${container}>`
  const { open, close } = child
    ? indentedBlock(state.lineBreak, indent, opening, closing, `<${child}>`, `</${child}>`)
    : { open: opening, close: closing }
  return {
    from: line.from + indent.length,
    to: pos,
    filter: false,
    options: [{
      label: trigger,
      detail: label,
      type: 'keyword',
      apply(view, completion, from, to) {
        const { state } = view
        const currentLine = state.doc.lineAt(from)
        if (currentLine.from + indent.length !== from || currentLine.to !== to || currentLine.text !== indent + trigger)
          return
        view.dispatch({
          changes: { from, to, insert: open + close },
          selection: { anchor: from + state.toText(open).length },
          annotations: [pickedCompletion.of(completion), isolateHistory.of('full')],
          userEvent: 'input.complete',
        })
      },
    }],
  }
}
