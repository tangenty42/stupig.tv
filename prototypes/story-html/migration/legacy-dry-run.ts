import type MarkdownIt from 'markdown-it'
import type Token from 'markdown-it/lib/token.mjs'
import type { ArchiveNode } from '../../../packages/stml/src/core.cutover-20261130.ts'
/* eslint-disable perfectionist/sort-imports -- Frozen cutover bundles depend on this import order. */
import { stringify } from 'yaml'
import { alert_labels, alert_marker_line_pattern } from '../../../app/features/content/markdown/alerts.ts'
import { read_html_tag } from '../../../server/shared/content-carousel.ts'
import { content_fullwidth_emphasis_plugin } from '../../../server/shared/content-fullwidth-emphasis.ts'
import { html_no_markdown_tags, html_table_tags } from '../../../server/shared/content-html.ts'
import { create_direct_content_markdown_parser, dedent_html_inner, split_html_wrappers } from '../../../server/shared/content-markdown-syntax.ts'
import { content_private_plugin, private_content_boundary_scan } from '../../../server/shared/content-private.ts'
import { content_ref_suffix, parse_content_ref } from '../../../server/shared/content-reference.ts'
import { archiveHtmlParser, archiveTags, parseArchive, publicArchive } from '../../../packages/stml/src/core.cutover-20261130.ts'
import { archiveSpecialLabels, isRetiredArchiveLabel } from '@stupig/stml/labels'
import { formatArchiveReference, parseArchiveReference } from '@stupig/stml/references'
import { readLegacyCover, readLegacyFrontMatter } from './legacy-front-matter.ts'
/* eslint-enable perfectionist/sort-imports */

type Placement = 'cover' | 'link' | 'image' | 'media'

interface LegacyReference {
  destination: string
  convertedDestination: string
  placement: Placement
  private: boolean
}

interface ConversionIssue {
  severity: 'warning' | 'blocked'
  code: string
}

export interface LegacyConversion {
  source: string | null
  issues: ConversionIssue[]
  references: LegacyReference[]
  privateRanges: number
  publicProjectionVerified: boolean
}

interface RenderEnvironment {
  report: (severity: ConversionIssue['severity'], code: string) => void
  references: LegacyReference[]
  privateDepth: number
  renderDepth: number
  carouselDepth: number
}

const internalScheme = /^(?:att|content):/i
const phrasingWrapper = /^(?:[abipqsu]|abbr|bdi|bdo|cite|del|dt|em|h[1-6]|ins|mark|rp|rt|ruby|small|span|strong|sub|summary|sup|time)$/u

function convertDestination(destination: string, place: Placement, env: RenderEnvironment) {
  const legacy = parse_content_ref(destination)
  if (! legacy && ! internalScheme.test(destination))
    return destination

  const formatted = legacy && ('path' in legacy
    ? formatArchiveReference('att', legacy.path)
    : formatArchiveReference('content', legacy.title))
  const suffix = content_ref_suffix(destination)
  // The legacy summary stores an attachment name, while body destinations retain their options.
  if (place === 'cover' && formatted && suffix)
    env.report('warning', 'legacy-cover-attachment-options-ignored')
  const converted = formatted ? formatted + (place === 'cover' ? '' : suffix) : null
  if (! converted || ! parseArchiveReference(converted)) {
    env.report('blocked', legacy ? 'html-reference-name' : 'legacy-reference-invalid')
    return destination
  }
  env.references.push({ destination, convertedDestination: converted, placement: place, private: env.privateDepth > 0 })
  return converted
}

function escapeHtml(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

function attributes(values: readonly [string, string][]) {
  return values.map(([name, value]) => ` ${name}="${escapeHtml(value)}"`).join('')
}

function blockDescendant(html: string) {
  let block = false
  archiveHtmlParser.parse(html).iterate({
    enter(node) {
      if (! block && (node.name === 'OpenTag' || node.name === 'SelfClosingTag')) {
        const name = node.node.getChild('TagName')
        if (name && archiveTags[html.slice(name.from, name.to).toLowerCase()]?.block)
          block = true
      }
      return ! block
    },
  })
  return block
}

function linkClose(tokens: Token[], index: number) {
  const level = tokens[index]!.level
  for (let candidate = index + 1; candidate < tokens.length; candidate ++) {
    const token = tokens[candidate]!
    if (token.type === 'link_close' && token.level === level)
      return candidate
  }
  return - 1
}

function flagRawInternal(html: string, env: RenderEnvironment) {
  archiveHtmlParser.parse(html).iterate({
    enter(node) {
      if (node.name !== 'OpenTag' && node.name !== 'SelfClosingTag')
        return
      const tag = read_html_tag(html, node.from)
      if (tag?.attrs.some(([name, value]) => ['href', 'src', 'poster'].includes(name) && internalScheme.test(value)))
        env.report('blocked', 'raw-html-internal-reference')
    },
  })
}

function migrateCover(value: string, env: RenderEnvironment) {
  const cover = readLegacyCover(value)
  if (! cover) {
    env.report('blocked', 'legacy-cover-syntax')
    return value
  }
  const { destination, alt } = cover
  if (alt)
    env.report('warning', 'cover-alt-removed')
  const bareAttachment = ! destination.startsWith('#') && ! /^[a-z][\w+.-]*:/i.test(destination)
    && destination.split('/').every(Boolean)
  let converted: string
  if (bareAttachment) {
    const source = `att://${destination}`
    const attachment = formatArchiveReference('att', destination)
    if (! attachment) {
      env.report('blocked', 'legacy-cover-name')
      return value
    }
    converted = attachment
    env.references.push({ destination: source, convertedDestination: attachment, placement: 'cover', private: false })
  }
  else {
    converted = convertDestination(destination, 'cover', env)
  }
  return converted
}

function createRenderer(env: RenderEnvironment) {
  const md = create_direct_content_markdown_parser().use(content_fullwidth_emphasis_plugin)
  content_private_plugin(md, () => env.carouselDepth > 0)

  function renderNested(input: string, inline = false) {
    if (env.renderDepth >= 64) {
      env.report('blocked', 'legacy-render-nesting-limit')
      return escapeHtml(input)
    }
    env.renderDepth ++
    try {
      return inline ? md.renderInline(input) : md.render(input)
    }
    finally {
      env.renderDepth --
    }
  }

  md.renderer.rules.softbreak = () => ' '
  md.renderer.rules.link_open = (tokens, index) => {
    const token = tokens[index]!
    const close = linkClose(tokens, index)
    if (close < 0) {
      env.report('blocked', 'legacy-link-boundary')
      return ''
    }
    const href = token.attrGet('href') ?? ''
    const src = convertDestination(href, 'link', env)
    const title = token.attrGet('title')
    const attrs = attributes(title === null ? [['src', src]] : [['src', src], ['title', title]])
    if (close === index + 1 && parse_content_ref(href)?.kind === 'attachment') {
      tokens[close]!.tag = ''
      return `<file-card${attrs} />`
    }
    tokens[close]!.tag = 'link-card'
    return `<link-card${attrs}>`
  }
  md.renderer.rules.link_close = (tokens, index) => tokens[index]!.tag ? `</${tokens[index]!.tag}>` : ''
  md.renderer.rules.image = (tokens, index) => {
    const token = tokens[index]!
    const href = token.attrGet('src') ?? ''
    const iframe = href.startsWith('iframe://')
    const tag = iframe ? 'iframe-card' : 'image-card'
    const src = convertDestination(href, iframe ? 'media' : 'image', env)
    const title = token.attrGet('title')
    const attrs = attributes(title === null ? [['src', src]] : [['src', src], ['title', title]])
    return `<${tag}${attrs}>${renderNested(token.content, true)}</${tag}>`
  }

  const codeRule: NonNullable<MarkdownIt['renderer']['rules']['fence']> = (tokens, index) => {
    const token = tokens[index]!
    const info = md.utils.unescapeAll(token.info).trim()
    const language = info.split(/\s+/u, 1)[0]
    // Keep literal LF independent from the target editor's structural pre indentation.
    const code = escapeHtml(token.content).replaceAll('\n', '&#10;')
    const attrs = language ? attributes([['class', `language-${language}`]]) : ''
    return `<pre><code${attrs}>${code}</code></pre>\n`
  }
  md.renderer.rules.fence = codeRule
  md.renderer.rules.code_block = codeRule

  function privateElement(token: Token, inline: boolean) {
    env.privateDepth ++
    try {
      const content = renderNested(token.content, inline)
      return `<good>${inline ? content : `\n${content}`}</good>${inline ? '' : '\n'}`
    }
    finally {
      env.privateDepth --
    }
  }
  md.renderer.rules.content_private_block = (tokens, index) => privateElement(tokens[index]!, false)
  md.renderer.rules.content_private_inline = (tokens, index) => privateElement(tokens[index]!, true)

  function carousel(token: Token, inline: boolean) {
    env.carouselDepth ++
    try {
      // Legacy standalone carousel splits paragraphs into items.
      const content = inline ? renderNested(token.content, true) : renderCarouselBlocks(token.content)
      return `<carousel${attributes(token.attrs ?? [])}>${content}</carousel>${inline ? '' : '\n'}`
    }
    finally {
      env.carouselDepth --
    }
  }
  function renderCarouselBlocks(input: string) {
    if (env.renderDepth >= 64) {
      env.report('blocked', 'legacy-render-nesting-limit')
      return escapeHtml(input)
    }
    env.renderDepth ++
    try {
      const tokens = md.parse(input, {})
      const chunks: string[] = []
      for (let start = 0; start < tokens.length;) {
        const token = tokens[start]!
        if (token.type === 'paragraph_open' && tokens[start + 1]?.type === 'inline' && tokens[start + 2]?.type === 'paragraph_close') {
          chunks.push(md.renderer.renderInline(tokens[start + 1]!.children ?? [], md.options, {}).trim())
          start += 3
          continue
        }
        let end = start + 1
        if (token.nesting === 1) {
          while (end < tokens.length && ! (tokens[end]!.nesting === - 1 && tokens[end]!.level === token.level))
            end ++
          end = Math.min(end + 1, tokens.length)
        }
        chunks.push(md.renderer.render(tokens.slice(start, end), md.options, {}).trim())
        start = end
      }
      return chunks.filter(Boolean).join(' ')
    }
    finally {
      env.renderDepth --
    }
  }
  md.renderer.rules.content_carousel_block = (tokens, index) => carousel(tokens[index]!, false)
  md.renderer.rules.content_carousel_inline = (tokens, index) => carousel(tokens[index]!, true)

  md.renderer.rules.html_inline = (tokens, index) => {
    const content = tokens[index]!.content
    flagRawInternal(content, env)
    return content
  }
  md.renderer.rules.html_block = (tokens, index) => {
    const content = tokens[index]!.content
    const chunks = split_html_wrappers(content)
    if (! chunks) {
      flagRawInternal(content, env)
      return content
    }
    return `${chunks.map(({ tag, attrs: rawAttrs, inner, source, closed }) => {
      if (! closed || html_no_markdown_tags.has(tag) || html_table_tags.has(tag)) {
        flagRawInternal(source, env)
        return source
      }
      const open = `<${tag}${rawAttrs}>`
      flagRawInternal(open, env)
      const innerSource = dedent_html_inner(inner)
      return `${open + renderNested(innerSource, phrasingWrapper.test(tag))}</${tag}>`
    }).join('\n')}\n`
  }

  md.core.ruler.after('block', 'dry-run-alert', (state) => {
    for (let index = 0; index + 3 < state.tokens.length; index ++) {
      const [quote, open, marker, close] = state.tokens.slice(index, index + 4)
      if (quote?.type !== 'blockquote_open' || open?.type !== 'paragraph_open' || marker?.type !== 'inline' || close?.type !== 'paragraph_close')
        continue
      const [first, ... body] = marker.content.trim().split('\n')
      const match = alert_marker_line_pattern.exec(first!)
      if (! match)
        continue
      const type = match[1] as keyof typeof alert_labels
      const title = match[2]?.trim() || alert_labels[type]
      quote.meta = { alertType: type.toLowerCase(), alertTitle: title }
      if (body.length)
        marker.content = body.join('\n')
      else
        state.tokens.splice(index + 1, 3)
    }
  })
  md.renderer.rules.blockquote_open = (tokens, index, options, _environment, self) => {
    const token = tokens[index]!
    if (! token.meta?.alertType)
      return self.renderToken(tokens, index, options)
    env.report('warning', 'alert-preview-style')
    return `<blockquote class="markdown-alert markdown-alert-${token.meta.alertType}"><p><strong>${escapeHtml(token.meta.alertTitle)}</strong></p>\n`
  }

  for (const tag of ['th', 'td', 'caption'] as const) {
    md.renderer.rules[`${tag}_open`] = (tokens, index, options, _environment, self) => {
      const token = tokens[index]!
      const style = token.attrGet('style')
      if (style) {
        const alignment = /^text-align:\s*(left|center|right)\s*;?$/u.exec(style)?.[1]
        if (! alignment && style.trim() !== 'caption-side: bottom') {
          env.report('blocked', 'legacy-table-style')
        }
        else {
          token.attrs = token.attrs?.filter(([name]) => name !== 'style') ?? null
          if (alignment) {
            token.attrJoin('class', `archive-align-${alignment}`)
            env.report('warning', 'table-alignment-preview-style')
          }
          else {
            token.attrJoin('class', 'archive-caption-bottom')
          }
        }
      }
      return self.renderToken(tokens, index, options)
    }
  }

  md.renderer.rules.paragraph_open = (tokens, index, options, environment, self) => {
    const token = tokens[index]!
    const inline = tokens[index + 1]
    const close = tokens[index + 2]
    if (token.hidden || inline?.type !== 'inline' || close?.type !== 'paragraph_close')
      return self.renderToken(tokens, index, options)
    const content = self.renderInline(inline.children ?? [], options, environment)
    inline.children = []
    if (blockDescendant(content)) {
      token.tag = 'div'
      close.tag = 'div'
    }
    return self.renderToken(tokens, index, options) + content
  }

  return { render: (source: string) => renderNested(source) }
}

function maskPrivate(
  source: string,
  ranges: ReturnType<typeof private_content_boundary_scan>['ranges'],
) {
  let start = 0
  let masked = ''
  let count = 0
  for (const range of [... ranges].sort((a, b) => a.from - b.from || b.to - a.to)) {
    if (range.from < start)
      continue
    masked += `${source.slice(start, range.from)}<good></good>`
    if (range.block && range.to < source.length && ! /[\r\n]/u.test(source[range.to]!))
      masked += '\n'
    start = range.to
    count ++
  }
  return { source: masked + source.slice(start), count }
}

function countRedactions(nodes: NonNullable<ReturnType<typeof publicArchive>>['nodes']): number {
  return nodes.reduce((sum, node) => sum + (node.type === 'redacted' ? 1 : node.type === 'element' ? countRedactions(node.children) : 0), 0)
}

export function convertLegacyArchive(markdown: string): LegacyConversion {
  const issues: ConversionIssue[] = []
  const references: LegacyReference[] = []
  const seen = new Set<string>()
  const report = (severity: ConversionIssue['severity'], code: string) => {
    if (! seen.has(code)) {
      seen.add(code)
      issues.push({ severity, code })
    }
  }
  const env: RenderEnvironment = { report, references, privateDepth: 0, renderDepth: 0, carouselDepth: 0 }
  const frontMatter = readLegacyFrontMatter(markdown)
  let privateRanges = 0
  const result = (source: string | null, publicProjectionVerified = false): LegacyConversion => ({
    source, issues, references, privateRanges, publicProjectionVerified,
  })
  if (! frontMatter.valid) {
    report('blocked', 'legacy-front-matter')
    return result(null)
  }
  const labels = (frontMatter.fields.get('label') ?? '').split(/\s+/u).filter(Boolean)
  if (archiveSpecialLabels.some(label => labels.includes(label))) {
    report('blocked', 'legacy-special-label-collision')
    return result(null)
  }
  const boundaries = private_content_boundary_scan(markdown)
  if (boundaries.diagnostics.length || boundaries.ranges.some(range => range.from < frontMatter.bodyFrom)) {
    report('blocked', 'legacy-private-boundary')
    return result(null)
  }
  const masked = maskPrivate(markdown, boundaries.ranges)
  privateRanges = masked.count
  try {
    const fields: Record<string, string | string[]> = {}
    for (const [name, value] of frontMatter.fields) {
      if (name === 'label')
        fields.labels = labels.map(label => isRetiredArchiveLabel(label) ? `/${label.slice(1)}` : label)
      else
        fields[name] = name === 'cover' && value ? migrateCover(value, env) : value
    }
    const header = `---\n${stringify(fields, { indent: 2, lineWidth: 0 })}---\n`
    const source = header + createRenderer(env).render(markdown.slice(frontMatter.bodyFrom))
    const parsed = parseArchive(source)
    const projected = publicArchive(parsed)
    if (! projected) {
      report('blocked', 'html-target-diagnostics')
      return result(source)
    }
    // At this stage the prototype has no resource lookup callback. A
    // reference diagnostic means the new syntax itself cannot use a target.
    if (parsed.diagnostics.some(issue => issue.source === 'reference'))
      report('blocked', 'html-target-reference')
    if (! privateRanges) {
      const verified = countRedactions(projected.nodes) === 0
      if (! verified)
        report('blocked', 'public-private-projection-mismatch')
      return result(source, verified)
    }
    const probeEnv = { ... env, references: [], report: () => {} }
    const probeSource = header + createRenderer(probeEnv).render(masked.source.slice(frontMatter.bodyFrom))
    const probe = publicArchive(parseArchive(probeSource))
    const verified = probe !== null && countRedactions(projected.nodes) === privateRanges
      && JSON.stringify(projected) === JSON.stringify(probe)
    if (! verified)
      report('blocked', 'public-private-projection-mismatch')
    return result(source, verified)
  }
  catch {
    report('blocked', 'legacy-conversion-failed')
    return result(null)
  }
}

/** Finalize a successful old Markdown conversion using the current card syntax. */
export function finalizeLegacyArchive(source: string) {
  const replacements: { from: number, to: number, markup: string }[] = []
  function visit(node: ArchiveNode) {
    if (node.type !== 'element')
      return
    if (node.tag === 'link-card' && node.openTo === node.closeFrom && node.closeTo !== undefined
      && node.attrs.src && parseArchiveReference(node.attrs.src)?.scheme === 'content') {
      // The old renderer showed a summary only when no label tokens preceded the closing tag.
      const attrs = source.slice(node.openName.to, node.openTo - 1)
      replacements.push({ from: node.openFrom, to: node.closeTo, markup: `<story-card${attrs} />` })
    }
    node.children.forEach(visit)
  }
  parseArchive(source).nodes.forEach(visit)

  let cursor = 0
  let output = ''
  for (const { from, to, markup } of replacements) {
    output += source.slice(cursor, from) + markup
    cursor = to
  }
  return { source: output + source.slice(cursor), storyCards: replacements.length }
}

function useTextAlignmentClasses(source: string) {
  if (! source.includes('archive-align-'))
    return source

  const parts: string[] = []
  let cursor = 0
  function visit(node: ArchiveNode) {
    if (node.type !== 'element')
      return
    if (node.tag === 'th' || node.tag === 'td') {
      const attribute = node.attributes.find(({ name }) => name === 'class')
      if (attribute?.valueFrom !== undefined && attribute.valueTo !== undefined) {
        const { valueFrom, valueTo } = attribute
        const value = source.slice(valueFrom, valueTo)
        const next = value.replace(/(^|[\t\n\f\r ])archive-align-(left|center|right)(?=$|[\t\n\f\r ])/gu, '$1text-$2')
        if (next !== value) {
          parts.push(source.slice(cursor, valueFrom), next)
          cursor = valueTo
        }
      }
    }
    node.children.forEach(visit)
  }
  parseArchive(source).nodes.forEach(visit)
  parts.push(source.slice(cursor))
  return parts.join('')
}

/** The 2026-11-30 database migration still uses the frozen conversion above. */
export function convertLegacyArchiveToStml(markdown: string): LegacyConversion {
  const converted = convertLegacyArchive(markdown)
  if (! converted.source || converted.issues.some(issue => issue.severity === 'blocked'))
    return converted
  const { source } = finalizeLegacyArchive(converted.source)
  return { ... converted, source: useTextAlignmentClasses(source) }
}
