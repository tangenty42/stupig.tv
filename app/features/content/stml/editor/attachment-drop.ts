import type { EditorState } from '@codemirror/state'
import type { ContentAttachment } from '@shared/types/content'
import type { ArchiveNode, FrontMatterField } from '@stupig/stml'
import { editorKind, readArchive, readEditorHeader, stmlResourceSlot } from '@stupig/stml/editor'
import { frontMatterValueRange } from '@stupig/stml/front-matter'
import { coverAccessMessages, coverAccessProblem } from '@stupig/stml/id-references'

export const invalid_drop = '这里不能插入附件，请拖到正文插槽、卡片 src 或封面值中'

function cover_value(state: EditorState, field: FrontMatterField, position: number) {
  const { doc } = state
  const { from, to } = frontMatterValueRange(field)
  const marker = doc.lineAt(field.valueFrom)
  const assignment = doc.sliceString(field.nameTo, field.valueFrom)
  if (! /^[ \t]*:[ \t]*$/u.test(assignment) || (! field.style && from !== to))
    return
  // The key itself is a useful target for an empty cover. Exclude YAML comments.
  const marker_end = field.style === 'block'
    ? field.valueFrom + /^[|>0-9+-]*/u.exec(doc.sliceString(field.valueFrom, marker.to))![0].length
    : to
  if (position < field.nameFrom || (position > marker_end && (! field.blockContent || position < from || position > to)))
    return
  if (field.style === 'block' && ! field.blockContent) {
    const indent = /^ */u.exec(marker.text)![0]
    return { from: marker.to, to: marker.to, prefix: `\n${indent}  `, suffix: '' }
  }
  const quote = field.style === 'single' ? '\'' : field.style === 'double' ? '"' : ''
  if (quote && (to - from < 2 || doc.sliceString(to - 1, to) !== quote))
    return
  const prefix = doc.sliceString(from - 1, from) === ':' ? ' ' : ''
  const suffix = doc.sliceString(to, to + 1) === '#' ? ' ' : ''
  return { from, to, prefix: prefix + quote, suffix: quote + suffix }
}

function src_value(state: EditorState, nodes: readonly ArchiveNode[], position: number) {
  while (true) {
    const node = nodes.find(child => child.from < position && position < child.to)
    if (node?.type !== 'element' || node.tag === 'code' || node.tag === 'pre')
      return
    if (position >= node.openTo) {
      nodes = node.children
      continue
    }
    const { tag } = node
    if (tag !== 'image-card' && tag !== 'file-card' && tag !== 'link-card')
      return
    const attrs = node.attributes.filter(attr => attr.name === 'src')
    const { valueFrom: from, valueTo: to } = attrs[0] ?? {}
    if (attrs.length !== 1 || from === undefined || to === undefined || position < from || position > to)
      return
    const quote = state.sliceDoc(from - 1, from)
    if (quote === '"' || quote === '\'') {
      if (state.sliceDoc(to, to + 1) !== quote)
        return
    }
    else if (state.sliceDoc(to - 1, to + 1) === '/>') {
      // An unquoted value can swallow the slash of a self-closing tag.
      return
    }
    const caption = tag === 'link-card' && node.children.some(child => child.type === 'element' || child.text.trim())
    return { tag, caption, from, to, prefix: '', suffix: '' } as const
  }
}

export function attachment_target(state: EditorState, position: number) {
  if (stmlResourceSlot(state, position))
    return { tag: 'slot' as const }
  const archive = readArchive(state)
  const header = archive?.frontMatter ?? readEditorHeader(state)
  if (header.status === 'unclosed')
    return
  if (position < header.bodyFrom) {
    const fields = header.fields.filter(field => field.name === 'cover')
    if (editorKind(state) !== 'story' || fields.length !== 1)
      return
    const range = cover_value(state, fields[0]!, position)
    return range && { tag: 'cover' as const, ... range }
  }
  return archive && src_value(state, archive.nodes, position)
}

export type AttachmentTarget = NonNullable<ReturnType<typeof attachment_target>>

export function attachment_error(target: AttachmentTarget, count: number, file?: Pick<ContentAttachment, 'is_image' | 'is_private' | 'original_only'>) {
  if (target.tag === 'slot')
    return
  if (count !== 1)
    return target.tag === 'cover' ? '封面只能拖入一张非机密图片' : 'src 只能拖入一个附件'
  if (target.tag === 'cover') {
    if (! file?.is_image)
      return '封面只能拖入一张非机密图片'
    const problem = coverAccessProblem(file.is_private, file.original_only)
    return problem && coverAccessMessages[problem]
  }
  if (target.tag === 'image-card' && ! file?.is_image)
    return '图片卡片只能拖入一张图片'
  if (target.tag === 'link-card' && target.caption && ! file)
    return '带内容的链接卡片不能引用文件夹'
}
