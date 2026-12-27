import type { ParsedNode, Scalar } from 'yaml'
import type { ArchiveDiagnostic, SourceRange } from './core.ts'
import type { ArchiveDiagnosticCode } from './lint-codes.ts'
import { CST, isAlias, isMap, isScalar, isSeq, Lexer, parseDocument } from 'yaml'
import { isRetiredArchiveLabel } from './labels.ts'
import { archiveLintSeverity } from './lint-codes.ts'

export interface FrontMatterBoundary {
  status: 'complete' | 'missing' | 'unclosed'
  headerFrom: number
  headerTo: number
  bodyFrom: number
  yamlFrom: number
  yamlTo: number
}

type ScalarStyle = 'plain' | 'single' | 'double' | 'block'

export interface FrontMatterScalar extends SourceRange {
  value: string
  style: ScalarStyle
  blockContent?: SourceRange
}

export interface FrontMatterField extends SourceRange {
  name: string
  value: string | readonly string[] | undefined
  nameFrom: number
  nameTo: number
  valueFrom: number
  valueTo: number
  style?: ScalarStyle
  blockContent?: SourceRange
  items?: readonly FrontMatterScalar[]
  entries?: readonly (FrontMatterScalar & { name: string, nameFrom: number, nameTo: number })[]
}

export type ArchiveKind = 'story' | 'legal'

export const frontMatterKeys = {
  story: new Set(['title', 'labels', 'time', 'description', 'cover']),
  legal: new Set(['title', 'description', 'summary', 'scope']),
}

export interface FrontMatter extends FrontMatterBoundary {
  fields: readonly FrontMatterField[]
  diagnostics: readonly ArchiveDiagnostic[]
  literalRanges: readonly SourceRange[]
}

const fence = /^---[\t ]*$/u

function lineAt(source: string, from: number) {
  const newline = source.indexOf('\n', from)
  const end = newline === - 1 ? source.length : newline
  const to = source[end - 1] === '\r' ? end - 1 : end
  return { to, next: newline === - 1 ? end : end + 1, text: source.slice(from, to) }
}

export function scanFrontMatter(source: string): FrontMatterBoundary {
  const opening = lineAt(source, 0)
  const headerFrom = source.startsWith('\uFEFF') ? 1 : 0
  if (! fence.test(opening.text.slice(headerFrom)))
    return { status: 'missing', headerFrom: 0, headerTo: 0, bodyFrom: 0, yamlFrom: 0, yamlTo: 0 }

  const yamlFrom = opening.next
  for (let from = yamlFrom; from < source.length;) {
    const line = lineAt(source, from)
    if (fence.test(line.text))
      return { status: 'complete', headerFrom, headerTo: line.to, bodyFrom: line.next, yamlFrom, yamlTo: from }
    from = line.next
  }

  const end = source.length
  return { status: 'unclosed', headerFrom, headerTo: end, bodyFrom: end, yamlFrom, yamlTo: end }
}

/** Yields actual comment text and its offset just after the #, relative to the YAML. */
export function* yamlComments(yaml: string) {
  if (! yaml.includes('#'))
    return
  let offset = 0
  let nextIsScalar = false
  for (const token of new Lexer().lex(yaml)) {
    if (nextIsScalar) {
      nextIsScalar = false
    }
    else if (token === CST.SCALAR) {
      nextIsScalar = true
      continue
    }
    else if (token === CST.DOCUMENT || token === CST.FLOW_END) {
      continue
    }
    else if (CST.tokenType(token) === 'comment') {
      yield { from: offset + 1, text: token.slice(1) }
    }
    offset += token.length
  }
}

function styleOf(node: Scalar): ScalarStyle {
  if (node.type === 'QUOTE_SINGLE')
    return 'single'
  if (node.type === 'QUOTE_DOUBLE')
    return 'double'
  if (node.type === 'BLOCK_FOLDED' || node.type === 'BLOCK_LITERAL')
    return 'block'
  return 'plain'
}

export function frontMatterValueRange(field: FrontMatterField): SourceRange {
  return field.blockContent ?? { from: field.valueFrom, to: field.valueTo }
}

/** Highlight the address inside YAML quotes. Replacements still need the entire scalar. */
export function frontMatterAddressRange(field: FrontMatterField): SourceRange {
  const range = frontMatterValueRange(field)
  return (field.style === 'single' || field.style === 'double') && range.to - range.from >= 2
    ? { from: range.from + 1, to: range.to - 1 }
    : range
}

export function splitFrontMatter(source: string, lintFormatting = true, kind: ArchiveKind = 'story'): FrontMatter {
  const boundary = scanFrontMatter(source)
  const { status, headerFrom, yamlFrom, yamlTo } = boundary
  const fields: FrontMatterField[] = []
  const diagnostics: ArchiveDiagnostic[] = []
  const literalRanges: SourceRange[] = []
  const result = { ... boundary, fields, diagnostics, literalRanges }

  function report(range: SourceRange, code: ArchiveDiagnosticCode, message: string, fix?: ArchiveDiagnostic['fix']) {
    const severity = archiveLintSeverity(code)
    const diagnostic: ArchiveDiagnostic = { from: range.from, to: range.to, source: 'front-matter', code, message, severity }
    if (fix)
      diagnostic.fix = fix
    diagnostics.push(diagnostic)
  }

  if (status === 'missing') {
    report({ from: 0, to: lineAt(source, 0).to }, 'E02', '文档开头需要由 --- 包住的 Front Matter')
    return result
  }
  if (status === 'unclosed')
    report({ from: headerFrom, to: headerFrom + 3 }, 'E03', 'Front Matter 缺少结束的 ---')

  const yaml = source.slice(yamlFrom, yamlTo)
  for (const { from } of lintFormatting ? yamlComments(yaml) : []) {
    const to = yamlFrom + from - 1
    let start = to
    while (start > yamlFrom && /[\t ]/u.test(source[start - 1]!))
      start --
    if (to - start > 1 && start > yamlFrom && ! /[\r\n]/u.test(source[start - 1]!)) {
      const excess = { from: start + 1, to }
      report(excess, 'W29', '行内注释前有多余空白', [{ ... excess, insert: '' }])
    }
  }
  const document = parseDocument(yaml, { version: '1.2', keepSourceTokens: true, prettyErrors: false })
  const { contents } = document

  function rangeOf(range: readonly [number, number, ... number[]]): SourceRange {
    return { from: yamlFrom + Math.min(range[0], yaml.length), to: yamlFrom + Math.min(range[1], yaml.length) }
  }

  for (const issue of document.errors) {
    const [code, message]: [ArchiveDiagnosticCode, string] = issue.code === 'DUPLICATE_KEY'
      ? ['E04', '摘要字段重复']
      : issue.code === 'MULTIPLE_DOCS'
        ? ['E05', 'Front Matter 只支持一份 YAML 文档']
        : ['E06', `YAML 语法错误：${issue.message}`]
    report(rangeOf(issue.pos), code, message)
  }
  for (const issue of document.warnings) {
    if (issue.code !== 'TAG_RESOLVE_FAILED')
      report(rangeOf(issue.pos), 'W01', `YAML：${issue.message}`)
  }
  if (document.directives?.docStart || document.directives?.docEnd || document.directives?.yaml.explicit) {
    const marker = /^(?:%|---|\.\.\.).*$/mu.exec(yaml)
    if (marker)
      report(rangeOf([marker.index, marker.index + marker[0].trimEnd().length]), 'E07', 'Front Matter 内无需 YAML 指令或文档分隔符')
  }

  if (! isMap(contents)) {
    if (contents && ! document.errors.length)
      report(rangeOf(contents.range), 'E08', 'Front Matter 需要 YAML 字段映射')
    return result
  }

  function unsupported(node: ParsedNode, range: SourceRange, prefix?: readonly CST.SourceToken[]) {
    if (isAlias(node)) {
      report(range, 'E09', 'Front Matter 不支持 YAML 别名')
      return true
    }
    if (! node.tag && ! node.anchor)
      return false
    const token = prefix?.find(token => token.type === 'anchor' || token.type === 'tag')
    report(token ? rangeOf([token.offset, token.offset + token.source.length]) : range, 'E10', 'Front Matter 不支持 YAML 标签或锚点')
    return true
  }

  function readString(node: ParsedNode | null, range: SourceRange, code: ArchiveDiagnosticCode, message: string, prefix?: readonly CST.SourceToken[]): FrontMatterScalar | undefined {
    if (node && unsupported(node, range, prefix))
      return
    if (! isScalar(node) || typeof node.value !== 'string') {
      report(range, code, message)
      return
    }
    // YAML can decode a lone surrogate escape that MySQL cannot store in JSON metadata.
    if (/\p{Cs}/u.test(node.value)) {
      report(range, 'E06', 'YAML 字符串中的 Unicode 代理项必须成对出现')
      return
    }
    const style = styleOf(node)
    if (style === 'block' || /[\r\n]/u.test(source.slice(range.from, range.to)))
      literalRanges.push(range)
    const scalar: FrontMatterScalar = { ... range, value: node.value, style }
    if (style === 'block' && node.srcToken?.type === 'block-scalar') {
      const block = node.srcToken
      const newline = block.props.find((token): token is CST.SourceToken => token.type === 'newline')
      const trimmedStart = block.source.trimStart()
      if (newline && trimmedStart) {
        const start = yamlFrom + newline.offset + newline.source.length
        scalar.blockContent = {
          from: start + block.source.length - trimmedStart.length,
          to: start + block.source.trimEnd().length,
        }
      }
    }
    return scalar
  }

  unsupported(contents, rangeOf(contents.range))
  for (const { key, value, srcToken } of contents.items) {
    const keyRange = key ? rangeOf(key.range) : rangeOf(contents.range)
    const name = readString(key, keyRange, 'E11', '摘要字段名必须是字符串', srcToken?.start)
    if (! name)
      continue
    const valueRange = value ? rangeOf(value.range) : { from: keyRange.to, to: keyRange.to }
    const field: FrontMatterField = {
      from: keyRange.from,
      to: Math.max(keyRange.to, valueRange.to),
      name: name.value,
      nameFrom: keyRange.from,
      nameTo: keyRange.to,
      valueFrom: valueRange.from,
      valueTo: valueRange.to,
      value: undefined,
    }
    fields.push(field)

    if (kind === 'legal' && name.value === 'scope') {
      if (value && unsupported(value, valueRange, srcToken?.sep))
        continue
      if (! isMap(value)) {
        report(valueRange, 'LE02', 'scope 需填写 YAML 字段映射')
        continue
      }
      field.entries = value.items.flatMap((entry) => {
        const name = readString(entry.key, entry.key ? rangeOf(entry.key.range) : valueRange, 'E11', '范围字段名必须是字符串', entry.srcToken?.start)
        const text = readString(entry.value, entry.value ? rangeOf(entry.value.range) : name ?? valueRange, 'LE02', '范围字段需填写 YAML 字符串', entry.srcToken?.sep)
        return name && text ? [{ ... text, name: name.value, nameFrom: name.from, nameTo: name.to }] : []
      })
    }
    else if (kind === 'story' && name.value === 'labels') {
      if (value && unsupported(value, valueRange, srcToken?.sep))
        continue
      if (! isSeq(value) || (value.flow && value.items.length > 0)) {
        report(valueRange, 'SE02', 'labels 需用 YAML 列表逐行填写标签')
        continue
      }

      const items: FrontMatterScalar[] = []
      const seen = new Set<string>()
      const tokens = value.srcToken?.type === 'block-seq' ? value.srcToken.items : []
      const indentationIssues: SourceRange[] = []
      const indent = contents.srcToken?.type === 'block-map' ? contents.srcToken.indent + 2 : 2
      for (const [index, item] of value.items.entries()) {
        const marker = tokens[index]?.start.find(token => token.type === 'seq-item-ind')
        const range = item ? rangeOf(item.range) : valueRange
        if (lintFormatting && marker && marker.indent !== indent)
          indentationIssues.push(rangeOf([marker.offset - marker.indent, marker.offset + 1]))
        const itemRange = range.from === range.to && marker ? rangeOf([marker.offset, marker.offset + 1]) : range
        const label = readString(item, itemRange, 'SE03', '标签必须是非空字符串', tokens[index]?.start)
        if (! label)
          continue
        items.push(label)
        const from = marker ? yamlFrom + marker.offset : range.from
        if (label.style === 'block' || /[\r\n]/u.test(source.slice(from, range.to)) || /[\p{Cc}\u2028\u2029]/u.test(label.value)) {
          report(range, 'SE04', '每个标签必须写在一行内')
          continue
        }
        if (! label.value || label.value !== label.value.trim()) {
          report(range, 'SE05', '标签不能为空，首尾不能有空白')
          continue
        }
        if (isRetiredArchiveLabel(label.value))
          report(range, 'SE06', '特殊标签格式无效')
        if (seen.has(label.value))
          report(range, 'SW01', '标签有重复项')
        seen.add(label.value)
      }
      // YAML requires the whole sequence to keep the same indentation.
      const fix = indentationIssues.every(({ from, to }) => /^ *$/u.test(source.slice(from, to - 1)))
        ? indentationIssues.map(({ from, to }) => ({ from, to: to - 1, insert: ' '.repeat(indent) }))
        : undefined
      for (const [index, range] of indentationIssues.entries())
        report(range, 'SW02', '标签列表项应缩进两个空格', index === 0 ? fix : undefined)
      field.items = items
      field.value = items.map(item => item.value)
    }
    else if (frontMatterKeys[kind].has(field.name)) {
      const scalar = readString(value, valueRange, 'E17', `${name.value} 需填写 YAML 字符串`, srcToken?.sep)
      field.value = scalar?.value
      field.style = scalar?.style
      if (scalar?.blockContent)
        field.blockContent = scalar.blockContent
    }
  }

  return result
}
