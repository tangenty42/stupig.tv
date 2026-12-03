import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import type { MigrationCheckpoint, MigrationDatabase } from '../scripts/migration/contract'
import { parser } from '@lezer/html'
import { DecodingMode, EntityDecoder, htmlDecodeTree } from 'entities/lib/decode.js'
import { scanFrontMatter } from '../prototypes/story-html/src/front-matter.cutover-20261130'
import { define_migration } from '../scripts/migration/contract'

const html = parser.configure({ dialect: 'selfClosing' })
const legacyProtocol = 'iframe://'
const sourceTags = new Set(['audio', 'file-card', 'iframe', 'iframe-card', 'image-card', 'img', 'link-card', 'source', 'video'])
const literalTags = new Set(['code', 'pre', 'script', 'style', 'textarea'])
const protectionMarker = /^THIS IS A GOOD (?:(DOCUMENT)|(SECTION|COMMENT) (BEGIN|END))$/u
const batchSize = 16

interface SourceRange { from: number, to: number }

function protocolEnd(value: string) {
  if (value.slice(0, legacyProtocol.length).toLowerCase() === legacyProtocol)
    return legacyProtocol.length
  if (! value.includes('&'))
    return 0

  let decoded = ''
  let offset = 0
  const decoder = new EntityDecoder(htmlDecodeTree, code => decoded += String.fromCodePoint(code))
  while (offset < value.length && decoded.length < legacyProtocol.length) {
    if (value[offset] !== '&') {
      decoded += value[offset ++]
    }
    else {
      decoder.startEntity(DecodingMode.Attribute)
      const written = decoder.write(value, offset + 1)
      const consumed = written < 0 ? decoder.end() : written
      if (! consumed)
        return 0
      offset += consumed
    }
    if (! legacyProtocol.startsWith(decoded.toLowerCase()))
      return 0
  }
  return decoded.length === legacyProtocol.length ? offset : 0
}

export function rewritePlayerUrls(source: string) {
  const offset = scanFrontMatter(source).bodyFrom
  const body = source.slice(offset)
  const edits: SourceRange[] = []
  const protection: SourceRange[] = []
  const starts = { SECTION: [] as number[], COMMENT: [] as number[] }
  let from = 0
  const parts: string[] = []
  html.parse(body).iterate({
    enter(node) {
      if (node.name === 'Element') {
        const opener = node.node.getChild('OpenTag') ?? node.node.getChild('SelfClosingTag')
        const tag = opener?.getChild('TagName')
        if (tag && literalTags.has(body.slice(tag.from, tag.to).toLowerCase()))
          return false
      }
      if (node.name === 'Comment') {
        const comment = body.slice(node.from + 4, node.to).replace(/-->$/u, '')
        for (const line of comment.split(/\r\n|[\r\n]/u)) {
          const [, document, kind, boundary] = protectionMarker.exec(line.trim()) ?? []
          if (document)
            protection.push({ from: 0, to: body.length })
          if (kind === 'SECTION' || kind === 'COMMENT') {
            if (boundary === 'BEGIN')
              starts[kind].push(node.from)
            else
              protection.push({ from: starts[kind].pop() ?? 0, to: node.to })
          }
        }
      }
      if (node.name !== 'Attribute')
        return
      const name = node.node.getChild('AttributeName')
      const value = node.node.getChild('AttributeValue') ?? node.node.getChild('UnquotedAttributeValue')
      const tag = node.node.parent?.getChild('TagName')
      if (! name || ! value || ! tag)
        return
      const attrName = body.slice(name.from, name.to).toLowerCase()
      const tagName = body.slice(tag.from, tag.to).toLowerCase()
      const isUrl = (attrName === 'href' && tagName === 'a') || (attrName === 'src' && sourceTags.has(tagName))
        || (attrName === 'poster' && tagName === 'video')
      if (! isUrl)
        return
      const start = value.from + (/['"]/u.test(body[value.from]!) ? 1 : 0)
      const length = protocolEnd(body.slice(start, value.to))
      if (length) {
        parts.push(source.slice(from, offset + start), 'https://')
        from = offset + start + length
        edits.push({ from: start, to: start + length })
      }
    },
  })
  // A missing end protects the remainder of the body. An unmatched end protects its preceding body.
  for (const start of [... starts.SECTION, ... starts.COMMENT])
    protection.push({ from: start, to: body.length })
  protection.sort((first, second) => first.from - second.from)
  let rangeIndex = 0
  const protectedContent = edits.some((edit) => {
    while (protection[rangeIndex] && protection[rangeIndex]!.to <= edit.from)
      rangeIndex ++
    const range = protection[rangeIndex]
    return !! range && range.from < edit.to
  })
  return { source: edits.length ? parts.join('') + source.slice(from) : source, edits: edits.length, protectedContent }
}

interface Story extends RowDataPacket {
  id: string
  markdown: string
  revision: number
  draft_id: string | null
  draft_markdown: string | null
  published_main_revision: number | null
  unpublished_changes: 0 | 1 | null
}

interface Draft extends RowDataPacket {
  id: string
  markdown: string
}

type Phase = 'stories' | 'drafts' | 'done'
interface Progress extends Record<string, string> { phase: Phase, after: string }

function progress(checkpoint: MigrationCheckpoint): Progress {
  if (checkpoint === null)
    return { phase: 'stories', after: '0' }
  if (typeof checkpoint === 'object' && ! Array.isArray(checkpoint) && typeof checkpoint.after === 'string'
    && (checkpoint.phase === 'stories' || checkpoint.phase === 'drafts' || checkpoint.phase === 'done')) {
    return { phase: checkpoint.phase, after: checkpoint.after }
  }
  throw new Error('Invalid HTTPS player URL migration checkpoint')
}

async function readStories(db: MigrationDatabase, after: string, lock: boolean) {
  const [rows] = await db.execute<Story[]>(`SELECT CAST(s.id AS CHAR) AS id, s.markdown, s.revision,
    d.id AS draft_id, d.markdown AS draft_markdown, d.published_main_revision, d.unpublished_changes
    FROM content_stories s LEFT JOIN content_story_drafts d ON d.story_id = s.id
    WHERE s.id > CAST(? AS UNSIGNED) ORDER BY s.id LIMIT ${batchSize}${lock ? ' FOR UPDATE' : ''}`, [after])
  return rows
}

async function readDrafts(db: MigrationDatabase, after: string, lock: boolean) {
  const [rows] = await db.execute<Draft[]>(`SELECT id, markdown FROM content_story_drafts
    WHERE story_id IS NULL AND id > ? ORDER BY id LIMIT ${batchSize}${lock ? ' FOR UPDATE' : ''}`, [after])
  return rows
}

async function inventory(db: MigrationDatabase) {
  const counts = { published: 0, drafts: 0, urls: 0, protected_author_content: 0 }
  function inspect(kind: 'published' | 'drafts', markdown: string) {
    const { edits, protectedContent } = rewritePlayerUrls(markdown)
    if (! edits)
      return
    counts[kind] ++
    counts.urls += edits
    if (protectedContent)
      counts.protected_author_content ++
  }

  for (let after = '0'; ;) {
    const rows = await readStories(db, after, false)
    if (! rows.length)
      break
    for (const story of rows) {
      inspect('published', story.markdown)
      if (story.draft_markdown !== null)
        inspect('drafts', story.draft_markdown)
    }
    after = rows.at(- 1)!.id
  }
  for (let after = ''; ;) {
    const rows = await readDrafts(db, after, false)
    if (! rows.length)
      break
    for (const draft of rows)
      inspect('drafts', draft.markdown)
    after = rows.at(- 1)!.id
  }
  return counts
}

function checkedRewrite(markdown: string) {
  const result = rewritePlayerUrls(markdown)
  if (result.protectedContent)
    throw new Error('Protected author content in HTTPS player URL migration')
  return result
}

async function updateDraft(db: MigrationDatabase, id: string, markdown: string, publishedBase: number | null, unpublished: 0 | 1) {
  // Fence pre-maintenance saves and old command receipts for every changed draft.
  const [result] = await db.execute<ResultSetHeader>(`UPDATE content_story_drafts
    SET markdown = ?, published_main_revision = ?, unpublished_changes = ?, draft_revision = draft_revision + 1,
      lease_epoch = lease_epoch + 1, lease_actor_id = NULL, lease_session_id = NULL, lease_page_id = NULL,
      lease_token_hash = NULL, lease_until = NULL, last_command_seq = 0, last_command_hash = NULL, last_command_result = NULL
    WHERE id = ?`, [markdown, publishedBase, unpublished, id])
  if (result.affectedRows !== 1)
    throw new Error('HTTPS player URL migration draft update did not affect one row')
}

async function updateStory(db: MigrationDatabase, story: Story) {
  const published = checkedRewrite(story.markdown)
  if (published.edits) {
    // The body_revision trigger advances the source identity. The snapshot is regenerated on demand.
    const [result] = await db.execute<ResultSetHeader>(`UPDATE content_stories
      SET markdown = ?, public_html_body = NULL, revision = revision + 1, updated_at = updated_at
      WHERE id = CAST(? AS UNSIGNED)`, [published.source, story.id])
    if (result.affectedRows !== 1)
      throw new Error('HTTPS player URL migration story update did not affect one row')
  }

  if (story.draft_id === null || story.draft_markdown === null)
    return
  const draft = checkedRewrite(story.draft_markdown)
  const base = published.edits && story.published_main_revision === story.revision ? story.revision + 1 : story.published_main_revision
  const unpublished = draft.source === published.source ? 0 : 1
  if (draft.edits || (published.edits && (base !== story.published_main_revision || unpublished !== story.unpublished_changes)))
    await updateDraft(db, story.draft_id, draft.source, base, unpublished)
}

export default define_migration({
  async plan(ctx) {
    const counts = await inventory(ctx.db)
    const blocked = counts.protected_author_content > 0
    return { summary: blocked ? '播放器地址迁移遇到受保护的作者内容' : '播放器地址 HTTPS 迁移预检通过', counts, blocked }
  },
  async apply(ctx) {
    let cursor = progress(ctx.checkpoint.value)
    while (cursor.phase !== 'done') {
      cursor = await ctx.transaction(async (db): Promise<Progress> => {
        let next: Progress
        if (cursor.phase === 'stories') {
          const rows = await readStories(db, cursor.after, true)
          for (const story of rows)
            await updateStory(db, story)
          next = rows.length ? { phase: 'stories', after: rows.at(- 1)!.id } : { phase: 'drafts', after: '' }
        }
        else {
          const rows = await readDrafts(db, cursor.after, true)
          for (const draft of rows) {
            const result = checkedRewrite(draft.markdown)
            if (result.edits)
              await updateDraft(db, draft.id, result.source, null, 1)
          }
          next = rows.length ? { phase: 'drafts', after: rows.at(- 1)!.id } : { phase: 'done', after: '' }
        }
        await ctx.checkpoint.save(next)
        return next
      })
    }
  },
  async verify(ctx) {
    return progress(ctx.checkpoint.value).phase === 'done' && (await inventory(ctx.db)).urls === 0
  },
})
