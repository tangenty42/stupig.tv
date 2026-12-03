import type { SyntaxNode, Tree } from '@lezer/common'
import type { ArchiveDiagnostic, ArchiveSourceEdit, ArchiveTagSpec } from './core.ts'
import { literalTags } from './source-format.ts'

const layoutSpace = /[\t\n\f\r ]/u
const lineBreak = /[\r\n]/u
const textNodes = new Set(['Text', 'EntityReference', 'CharacterReference', 'InvalidEntity'])

export function lintTagLayout(source: string, tree: Tree, bodyFrom: number, tags: Readonly<Record<string, ArchiveTagSpec>>): ArchiveDiagnostic[] {
  const diagnostics: ArchiveDiagnostic[] = []
  const newline = /\r\n|\n|\r/u.exec(source)?.[0] ?? '\n'

  function nodeText(node: SyntaxNode) {
    return source.slice(bodyFrom + node.from, bodyFrom + node.to)
  }

  function tagName(tag: SyntaxNode | null) {
    const name = tag?.getChild('TagName')
    return name && nodeText(name).toLowerCase()
  }

  function isBlock(tag: string) {
    return Object.hasOwn(tags, tag) && tags[tag]?.block
  }

  function fixBlockEdge(node: SyntaxNode, open: SyntaxNode, tag: string, from: number, to: number, atStart: boolean): ArchiveSourceEdit[] | undefined {
    const content = atStart ? node.childAfter(to - bodyFrom) : node.childBefore(from - bodyFrom)
    if (! content)
      return
    const name = content.name === 'Element' ? tagName(content.getChild('OpenTag') ?? content.getChild('SelfClosingTag')) : null
    const nativeBlockText = textNodes.has(content.name) && isBlock(tag) && ! tag.includes('-') && tag !== 'audio' && tag !== 'video' && tag !== 'iframe'
      && ! open.getChildren('Attribute').some((attribute) => {
        const name = attribute.getChild('AttributeName')
        return name && nodeText(name).toLowerCase() === 'class'
      })
    if (! (name && isBlock(name)) && ! nativeBlockText)
      return

    const openFrom = bodyFrom + open.from
    const firstColumn = Math.max(source.lastIndexOf('\n', openFrom - 1), source.lastIndexOf('\r', openFrom - 1)) + 1
    const indent = source.slice(firstColumn, openFrom)
    if (! /^[\t ]*$/u.test(indent))
      return undefined
    return [{ from, to, insert: newline + indent + (atStart ? '  ' : '') }]
  }

  function lintPair(node: SyntaxNode, open: SyntaxNode, tag: string) {
    const close = node.getChild('CloseTag')
    if (! open.getChild('EndTag') || ! close?.getChild('EndTag') || tag !== tagName(close))
      return

    const start = bodyFrom + open.to
    const end = bodyFrom + close.from
    let first = start
    let last = end
    while (first < last && layoutSpace.test(source[first]!))
      first ++
    while (last > first && layoutSpace.test(source[last - 1]!))
      last --
    if (first === last)
      return

    const openInline = ! lineBreak.test(source.slice(start, first))
    const closeInline = ! lineBreak.test(source.slice(last, end))
    if (openInline === closeInline)
      return

    const attached = openInline ? open : close
    const diagnostic: ArchiveDiagnostic = {
      from: bodyFrom + attached.from,
      to: bodyFrom + attached.to,
      message: `<${tag}> 的首尾标签应都与内容同行，或都换行`,
      severity: 'warning',
      source: 'format',
    }
    if (! literalTags.has(tag)) {
      const fix = fixBlockEdge(node, open, tag, openInline ? start : last, openInline ? first : end, openInline)
      if (fix)
        diagnostic.fix = fix
    }
    diagnostics.push(diagnostic)
  }

  tree.iterate({
    enter({ name, node }) {
      if (name !== 'Element')
        return
      const open = node.getChild('OpenTag')
      const tag = tagName(open)
      if (! tag || ! open)
        return
      lintPair(node, open, tag)
      if (tag === 'pre') {
        for (const child of node.getChildren('Element')) {
          const codeOpen = child.getChild('OpenTag')
          if (codeOpen && tagName(codeOpen) === 'code')
            lintPair(child, codeOpen, 'code')
        }
      }
      if (literalTags.has(tag))
        return false
    },
  })
  return diagnostics
}
