import type { ContentStoryAttachment, ContentStorySummary } from '@shared/types/content'
import { CompletionContext } from '@codemirror/autocomplete'
import { EditorState } from '@codemirror/state'
import { expect, it } from 'vitest'
import { attachment_item_presentation, folder_item_presentation } from '~/features/content/attachments/presentation'
import { project_workspace_rows } from '~/features/content/attachments/workspace-model'
import { compare_reference_completions, create_story_html_completion } from './completions'

function attachment(file_name: string, is_image: boolean): ContentStoryAttachment {
  return {
    file_name,
    mime_type: is_image ? 'image/png' : 'text/plain',
    file_size: 1024,
    is_image,
    version: 'v1',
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
  created_at: '', updated_at: '', desc: null, cover: null, cover_label: null, cover_version: null, cover_url: null,
}))

it('supplies business menu metadata and canonical literal references to HTML completion', async () => {
  const public_image = attachment('cards/训练 照片.png', true)
  const private_image = { ... attachment('cards/训练 机密.png.good', true), is_private: true }
  const { completion } = create_story_html_completion({
    stories: () => [... stories, { ... stories[1]!, id: 3, title: '计分 笔记', labels: ['现场记录', '#置顶'] }],
    story_id: () => 1,
    attachments: () => [... attachments, public_image, private_image, attachment('cards/sub/training.png', true), attachment('unsafe&name.txt', false)],
    folders: () => folders,
  })
  const context = new CompletionContext(EditorState.create(), 0, true)
  const position = { context, from: 0, to: 0 }
  const all = await completion!.resources!({ ... position, mode: 'insert', query: '' })
  expect(all).toContainEqual(expect.objectContaining({ src: 'content://计分 笔记', kind: 'story', presentation: { icon: 'lucide:book-open', tone: 'muted' } }))
  expect(all.filter(option => option.src.startsWith('att://')).map(option => option.src)).toEqual(['att://cards', 'att://note.txt', 'att://solo.png'])
  expect(all).toContainEqual(expect.objectContaining({ src: 'att://cards', kind: 'file', directory: true, presentation: folder_item_presentation() }))
  const children = await completion!.resources!({ ... position, mode: 'src', query: 'att://CARDS/' })
  expect(children[0]).toMatchObject({ src: 'att://cards/sub', label: 'sub', displayLabel: 'sub', directory: true })
  expect(children.map(option => option.displayLabel).filter(name => /^\d/u.test(name ?? ''))).toEqual(['1.png', '2.png', '10.png'])
  expect(children.find(option => option.src === 'att://cards/训练 机密.png.good')).toMatchObject({
    label: '训练 机密.png.good', displayLabel: '训练 机密.png.good', kind: 'image', attachment_key: 'cards/训练 机密.png.good',
    presentation: attachment_item_presentation(private_image),
  })
  expect(children.map(option => option.displayLabel)).not.toContain('training.png')
  const typed = await completion!.resources!({ ... position, mode: 'insert', query: 'cards/sub/train' })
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

it('uses the workspace directory order in both source options and CodeMirror comparisons', async () => {
  const files = ['10.txt', '2.txt', '1.txt'].map(name => attachment(name, false))
  const directories = ['z10', 'z2']
  const { completion } = create_story_html_completion({ stories: () => [], story_id: () => 1, attachments: () => files, folders: () => directories })
  const nodes = [
    ... directories.map((name, index) => ({ id: index + 2, parent_id: 1, name, path: name, kind: 'folder' as const, version: 'v1' })),
    ... files.map((file, index) => ({ id: index + 4, parent_id: 1, name: file.file_name, path: file.file_name, kind: 'file' as const, version: 'v1', attachment: file })),
  ]
  const expected = project_workspace_rows(nodes, [], 1, new Set()).map(row => row.name)
  expect(expected).toEqual(['z2', 'z10', '1.txt', '2.txt', '10.txt'])
  const context = new CompletionContext(EditorState.create(), 0, true)
  const options = await completion!.resources!({ context, from: 0, to: 0, mode: 'insert', query: '' })
  expect(options.map(option => option.displayLabel)).toEqual(expected)
  // CodeMirror applies its own comparator after source sorting; verify that
  // step cannot restore lexicographic order (1, 10, 2) or put files first.
  expect([... options].reverse().sort(compare_reference_completions).map(option => option.displayLabel)).toEqual(expected)
})
