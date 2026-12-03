import type { SyntaxNode, Tree } from '@lezer/common'
import type { ArchiveDiagnostic } from './core.ts'
import type { ArchiveDiagnosticCode } from './lint-codes.ts'

const lineBreak = /\r\n|\r|\n/u

export function lintTagSyntax(source: string, tree: Tree, bodyFrom: number): ArchiveDiagnostic[] {
  const diagnostics: ArchiveDiagnostic[] = []

  function raw({ from, to }: SyntaxNode) {
    return source.slice(bodyFrom + from, bodyFrom + to)
  }

  function warn(from: number, to: number, code: ArchiveDiagnosticCode, message: string, insert?: string) {
    const range = { from: bodyFrom + from, to: bodyFrom + to }
    const issue: ArchiveDiagnostic & { tagSyntaxFix?: true } = { ... range, source: 'format', severity: 'warning', code, message }
    if (insert !== undefined) {
      issue.fix = [{ ... range, insert }]
      issue.tagSyntaxFix = true
    }
    diagnostics.push(issue)
  }

  function checkName(name: SyntaxNode, code: ArchiveDiagnosticCode, message: string) {
    const value = raw(name)
    if (value !== value.toLowerCase())
      warn(name.from, name.to, code, message)
  }

  function checkGap(from: number, to: number, expected: string, code: ArchiveDiagnosticCode, message: string, fix = false) {
    const value = source.slice(bodyFrom + from, bodyFrom + to)
    // A line break gets its own warning. Other characters can be parser recovery.
    if (value !== expected && /^[ \t\f]*$/u.test(value))
      warn(from, to, code, message, fix ? expected : undefined)
  }

  tree.iterate({
    enter({ name: kind, node }) {
      if (kind !== 'OpenTag' && kind !== 'CloseTag' && kind !== 'SelfClosingTag')
        return
      const name = node.getChild('TagName')
      const start = node.getChild(kind === 'CloseTag' ? 'StartCloseTag' : 'StartTag')
      const end = node.getChild('EndTag') ?? node.getChild('SelfClosingEndTag')
      if (! name || ! start || ! end || end.to !== node.to)
        return false
      const attributes = node.getChildren('Attribute')
      if (node.getChild('⚠') || attributes.some(attribute => attribute.getChild('⚠')))
        return false

      const newline = lineBreak.exec(raw(node))
      if (newline) {
        const from = node.from + newline.index
        warn(from, from + newline[0].length, 'W33', '标签内不能换行')
      }

      checkName(name, 'W34', '标签名称必须小写')
      checkGap(start.to, name.from, '', 'W35', '标签名称前不能有空白')
      let previousEnd = name.to
      for (const attribute of attributes) {
        const attributeName = attribute.getChild('AttributeName')
        if (! attributeName)
          continue
        checkGap(previousEnd, attribute.from, ' ', 'W36', '属性前必须恰好有一个空格')
        previousEnd = attribute.to
        checkName(attributeName, 'W37', '属性名称必须小写')

        const equals = attribute.getChild('Is')
        const value = attribute.getChild('AttributeValue') ?? attribute.getChild('UnquotedAttributeValue')
        if (! equals || ! value)
          continue
        checkGap(attributeName.to, equals.from, '', 'W38', '属性等号前不能有空白')
        checkGap(equals.to, value.from, '', 'W39', '属性等号后不能有空白')
        if (value.name !== 'AttributeValue' || ! raw(value).startsWith('"'))
          warn(value.from, value.to, 'W40', '属性值必须用双引号包起来')
      }

      if (end.name === 'SelfClosingEndTag')
        checkGap(previousEnd, end.from, ' ', 'W42', '/> 前必须恰好有一个空格', true)
      else
        checkGap(previousEnd, end.from, '', 'W41', '> 前不能有空白')
      return false
    },
  })

  return diagnostics.sort((left, right) => left.from - right.from)
}
