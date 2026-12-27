import type { ContentAttachment, ContentStorySummary } from '@shared/types/content'
import { CompletionContext } from '@codemirror/autocomplete'
import { EditorState } from '@codemirror/state'
import { stmlEditor } from '@stupig/stml/editor'
import { expect, it, vi } from 'vitest'
import { attachment_item_presentation, folder_item_presentation } from '~/features/content/attachments/presentation'
import { project_workspace_rows } from '~/features/content/attachments/workspace-model'
import { attachment_error, attachment_target } from './attachment-drop'
import { compare_reference_completions, create_stml_completion } from './completions'

function attachment(file_name: string, is_image: boolean): ContentAttachment {
  return {
    file_name,
    mime_type: is_image ? 'image/png' : 'text/plain',
    file_size: 1024,
    is_image,
    url: `/objects/${file_name}`,
  }
}

const attachments = [
  attachment('cards/1.png', true),
  attachment('cards/10.png', true),
  attachment('cards/2.png', true),
  attachment('solo.png', true),
  attachment('note.txt', false),
]

const folders = ['cards', 'cards/sub']

const stories: ContentStorySummary[] = [1, 2].map(id => ({
  id, title: `档案${id}`, labels: ['#夯'], event_precision: 'day', event_dates: [],
  created_at: '', updated_at: '', desc: null, cover: null, cover_version: null, cover_url: null,
}))

it('reserves images needing original access for the body when dropping a file', () => {
  const original = { ... attachment('photo.gif', true), original_only: true as const }
  const doc = '---\ntitle: 记录\ncover: ""\n---\n<image-card src="" />'
  const state = EditorState.create({ doc, extensions: stmlEditor({ kind: 'story' }) })
  const cover = attachment_target(state, doc.indexOf('"') + 1)!
  const body = attachment_target(state, doc.lastIndexOf('"'))!
  expect(attachment_error(cover, 1, original)).toContain('原图')
  expect(attachment_error(body, 1, original)).toBeUndefined()
})

it('supplies business menu metadata and canonical literal references to HTML completion', async () => {
  const public_image = attachment('cards/训练 照片.png', true)
  const original = { ... attachment('cards/训练 动图.gif', true), original_only: true as const }
  const private_image = { ... attachment('cards/训练 机密.png.good', true), is_private: true }
  const { completion } = create_stml_completion({
    stories: () => [... stories, { ... stories[1]!, id: 3, title: '计分 笔记', labels: ['现场记录', '#置顶'] }],
    story_id: () => 1,
    attachments: () => [... attachments, public_image, private_image, original, attachment('cards/sub/training.png', true), attachment('unsafe&name.txt', false)],
    folders: () => folders,
  })
  const context = new CompletionContext(EditorState.create({ extensions: stmlEditor({ kind: 'story' }) }), 0, true)
  const position = { context, from: 0, to: 0 }
  const entries = await completion!.resources!({ ... position, mode: 'insert', query: 'story://' })
  expect(entries).toContainEqual(expect.objectContaining({ src: 'story-id://3', kind: 'story', presentation: { icon: 'lucide:book-open', tone: 'muted' } }))
  const all = await completion!.resources!({ ... position, mode: 'insert', query: 'att://' })
  expect(all.map(option => option.src)).toEqual(['att://cards', 'att://note.txt', 'att://solo.png'])
  expect(all).toContainEqual(expect.objectContaining({ src: 'att://cards', kind: 'file', directory: true, presentation: folder_item_presentation() }))
  const children = await completion!.resources!({ ... position, mode: 'src', query: 'att://CARDS/' })
  expect(children[0]).toMatchObject({ src: 'att://cards/sub', label: 'sub', displayLabel: 'sub', directory: true })
  expect(children.map(option => option.displayLabel).filter(name => /^\d/u.test(name ?? ''))).toEqual(['1.png', '2.png', '10.png'])
  expect(children.find(option => option.src === 'att://cards/训练 机密.png.good')).toMatchObject({
    label: '训练 机密.png.good', displayLabel: '训练 机密.png.good', kind: 'image', attachment_key: 'cards/训练 机密.png.good',
    presentation: attachment_item_presentation(private_image),
  })
  expect(children.map(option => option.displayLabel)).toContain('训练 动图.gif')
  expect(children.map(option => option.displayLabel)).not.toContain('training.png')
  const typed = await completion!.resources!({ ... position, mode: 'insert', query: 'att://cards/sub/train' })
  expect(typed.map(option => option.label)).toEqual(['training.png'])
  const cover_root = await completion!.resources!({ ... position, mode: 'cover', query: 'att://' })
  expect(cover_root.map(option => option.src)).toEqual(['att://cards', 'att://solo.png'])
  const cover = await completion!.resources!({ ... position, mode: 'cover', query: 'att://cards/训练' })
  expect(cover.map(option => option.src)).toEqual(['att://cards/训练 照片.png'])
  const special = await completion!.labels!({ ... position, query: '/' })
  expect(special).toContainEqual({ label: '/置顶', type: 'keyword' })
  const categories = await completion!.labels!({ ... position, query: '' })
  expect(categories).toEqual([{ label: '现场记录', type: 'keyword' }])
})

it('offers the same unversioned stories at the scheme root and anywhere inside a story ID', async () => {
  const { completion } = create_stml_completion({
    stories: () => stories, story_id: () => 1, attachments: () => [], folders: () => [],
  })
  const context = new CompletionContext(EditorState.create({ extensions: stmlEditor({ kind: 'story' }) }), 0, true)
  const lookup = (query: string, tag = 'content-card') => completion!.resources!({ context, from: 0, to: 0, mode: 'src', tag, query })
  for (const path of ['story://', 'story-id://', 'story-id://1', 'story-id://123/', 'story-id://123/latest', 'story-id://0', 'story-id://bad']) {
    expect(await lookup(path)).toMatchObject([{ label: '档案2', src: 'story-id://2' }])
    expect(await lookup(path, 'file-card')).toEqual([])
  }
  expect(await lookup('story://档案2/')).toEqual([])
})

it('only offers applicable name protocols at an empty attribute or a partial prefix', async () => {
  const search_entries = vi.fn(async () => [])
  const { completion } = create_stml_completion({
    stories: () => stories, story_id: () => 1, attachments: () => attachments, folders: () => folders, search_entries,
  })
  const context = new CompletionContext(EditorState.create({ extensions: stmlEditor({ kind: 'story' }) }), 0, true)
  async function lookup(tag: string, query = '', mode: 'src' | 'cover' | 'insert' = 'src') {
    const choices = await completion!.resources!({ context, from: 0, to: 0, mode, tag, query })
    return choices.map(item => item.label)
  }
  expect(await lookup('link-card')).toEqual(['story://', 'att://'])
  expect(await lookup('content-card')).toEqual(['story://'])
  expect(await lookup('file-card')).toEqual(['att://'])
  expect(await lookup('image-card')).toEqual(['att://'])
  expect(await lookup('iframe-card')).toEqual([])
  expect(await lookup('', '', 'cover')).toEqual(['att://'])
  expect(await lookup('link-card', '档案')).toEqual([])
  expect(await lookup('link-card', 'leg')).toEqual([])
  expect(await lookup('link-card', 'legal-id://2/1')).toEqual([])
  expect(await lookup('link-card', 'legal://privacy/')).toEqual([])
  expect(await lookup('link-card', 'story:')).toEqual(['story://'])
  expect(await lookup('link-card', 'att-id:/')).toEqual(['att://'])
  expect(await lookup('link-card', 'https://')).toEqual([])
  expect(search_entries).not.toHaveBeenCalled()
  expect(await lookup('link-card', 'att-id://')).toEqual(['cards', 'note.txt', 'solo.png'])
  for (const query of ['', 'att', 'story-id:', '档案', 'att://', 'story://', 'story://档案2/', 'story-id://2/'])
    expect(await lookup('', query, 'insert')).toEqual(await lookup('link-card', query))
})

it('reopens the policy list without querying the stored ID or version', async () => {
  const search_entries = vi.fn(async () => [
    { scheme: 'legal' as const, id: '12', name: '标题', key: 'privacy', version: 5 },
    { scheme: 'legal' as const, id: '3', name: '协议', key: 'terms', version: 1 },
  ])
  const { completion } = create_stml_completion({
    stories: () => [], story_id: () => null, search_entries, attachments: () => [], folders: () => [],
  })
  const context = new CompletionContext(EditorState.create({ extensions: stmlEditor({ kind: 'legal' }) }), 0, true)
  const root = { context, from: 0, to: 0, mode: 'src' as const, tag: 'link-card' }
  expect((await completion!.resources!({ ... root, query: '' })).map(item => item.label)).toEqual(['att://', 'legal://'])
  for (const query of ['st', 'story://', 'story-id://7'])
    expect(await completion!.resources!({ ... root, query })).toEqual([])
  expect(search_entries).not.toHaveBeenCalled()
  for (const query of ['legal-id://1', 'legal-id://12/', 'legal-id://12/5', 'legal-id://12/latest']) {
    const options = await completion!.resources!({ context, from: 0, to: 0, mode: 'src', tag: 'link-card', query })
    expect(options.map(option => option.src)).toEqual(['legal://privacy/', 'legal://terms/'])
    expect(search_entries).toHaveBeenLastCalledWith({ scheme: 'legal', name: '', search: true })
  }
})

it('separates numeric folder names from attachment IDs in src, cover and @', async () => {
  const { completion } = create_stml_completion({
    stories: () => [], story_id: () => null, folders: () => ['123'],
    attachments: () => [
      { ... attachment('根.png', true), id: 123 },
      { ... attachment('123/子.png', true), id: 456 },
    ],
  })
  const context = new CompletionContext(EditorState.create({ extensions: stmlEditor({ kind: 'story' }) }), 0, true)
  async function lookup(query: string, mode: 'src' | 'cover' | 'insert') {
    return await completion!.resources!({ context, from: 0, to: 0, mode, tag: mode === 'src' ? 'file-card' : undefined, query })
  }
  expect(await lookup('123', 'insert')).toEqual([])
  for (const mode of ['src', 'cover', 'insert'] as const) {
    expect(await lookup('att-id://', mode)).toEqual(await lookup('att://', mode))
    expect(await lookup('att://123', mode)).toMatchObject([{ src: 'att://123', directory: true }])
    expect(await lookup('att://123/', mode)).toMatchObject([{ src: 'att-id://456' }])
    expect(await lookup('att-id://123', mode)).toMatchObject([{ src: 'att://123', directory: true }, { src: 'att-id://123' }])
    expect(await lookup('att-id://123/', mode)).toEqual(await lookup('att://', mode))
  }
})

it('filters typed version prefixes by the exact policy ID and ignores non-policy slots', async () => {
  const id = '9007199254740993'
  const { completion } = create_stml_completion({
    stories: () => [], story_id: () => null, attachments: () => [], folders: () => [],
    search_entries: async (query) => {
      if (query.entryId === undefined) {
        expect(query).toMatchObject({ scheme: 'legal', latest: true })
        expect(query.search).toBeUndefined()
        return query.name === 'privacy' ? [{ scheme: 'legal', key: 'privacy', id, name: '生效标题', latest: true }] : []
      }
      expect(query).toEqual({ scheme: 'legal', name: '', search: true, entryId: id })
      return [
        { scheme: 'legal', id, name: '现名', version: 12 },
        { scheme: 'legal', id, name: '生效标题', version: 9, current: true },
        { scheme: 'legal', id, name: '旧名', version: 1 },
        { scheme: 'legal', id: '9007199254740992', name: '旧名', version: 1 },
      ]
    },
  })
  const context = new CompletionContext(EditorState.create({ extensions: stmlEditor({ kind: 'legal' }) }), 0, true)
  const lookup = (query: string, tag = 'link-card') => completion!.resources!({ context, from: 0, to: 0, mode: 'src', tag, query })
  expect(await lookup('legal://privacy/')).toMatchObject([
    { label: '生效标题', detail: '最新版', src: `legal-id://${id}/latest` },
    { label: '现名', detail: '第 12 版' },
    { label: '生效标题', detail: '第 9 版' },
    { label: '旧名', detail: '第 1 版' },
  ])
  expect(await lookup('legal://privacy/lat')).toMatchObject([
    { label: '生效标题', detail: '最新版', src: `legal-id://${id}/latest` },
  ])
  expect(await lookup('legal://privacy/1')).toMatchObject([
    { label: '现名', detail: '第 12 版', src: `legal-id://${id}/12` },
    { label: '旧名', detail: '第 1 版', src: `legal-id://${id}/1` },
  ])
  expect(await lookup('legal://missing/')).toEqual([])
  expect(await lookup('legal://生效标题/')).toEqual([])
  expect(await lookup(`legal-id://${id}/`, 'file-card')).toEqual([])
})

it('uses the workspace directory order in both source options and CodeMirror comparisons', async () => {
  const files = ['10.txt', '2.txt', '1.txt'].map(name => attachment(name, false))
  const directories = ['z10', 'z2']
  const { completion } = create_stml_completion({ stories: () => [], story_id: () => 1, attachments: () => files, folders: () => directories })
  const nodes = [
    ... directories.map((name, index) => ({ id: index + 2, parent_id: 1, name, path: name, kind: 'folder' as const, version: 'v1' })),
    ... files.map((file, index) => ({ id: index + 4, parent_id: 1, name: file.file_name, path: file.file_name, kind: 'file' as const, version: 'v1', attachment: file })),
  ]
  const expected = project_workspace_rows(nodes, [], 1, new Set()).map(row => row.name)
  expect(expected).toEqual(['z2', 'z10', '1.txt', '2.txt', '10.txt'])
  const context = new CompletionContext(EditorState.create({ extensions: stmlEditor({ kind: 'story' }) }), 0, true)
  const options = await completion!.resources!({ context, from: 0, to: 0, mode: 'insert', query: 'att://' })
  expect(options.map(option => option.displayLabel)).toEqual(expected)
  // CodeMirror applies its own comparator after source sorting; verify that
  // step cannot restore lexicographic order (1, 10, 2) or put files first.
  expect([... options].reverse().sort(compare_reference_completions).map(option => option.displayLabel)).toEqual(expected)
})
