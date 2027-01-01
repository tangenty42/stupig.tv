import type { ContentAttachment } from '@shared/types/content'
import { describe, expect, it } from 'vitest'
import { content_attachment_drag_type, content_attachment_stml, content_folder_drag_type, content_selection_stml, resolve_stml_selection } from '~/features/content/attachments/drag'
import { get_content_attachment_drag_data, get_content_folder_drag_data, set_content_attachment_drag_data, set_content_folder_drag_data, start_workspace_drag, workspace_drop } from './drag-transfer'

/** Minimal DataTransfer stand-in; the module only reads/writes these members. */
function fake_data_transfer() {
  const store = new Map<string, string>()
  return {
    effectAllowed: 'uninitialized',
    dropEffect: 'none',
    types: [] as string[],
    setData(type: string, value: string) {
      store.set(type, value)
      if (! this.types.includes(type)) {
        this.types.push(type)
      }
    },
    getData(type: string) {
      return store.get(type) ?? ''
    },
  }
}

function attachment(overrides: Partial<ContentAttachment> = {}): ContentAttachment {
  return {
    file_name: 'solo.png',
    mime_type: 'image/png',
    file_size: 1024,
    is_image: true,
    url: '/objects/solo.png',
    ... overrides,
  }
}

function start_attachment_drag(data: Parameters<typeof set_content_attachment_drag_data>[1]) {
  const transfer = fake_data_transfer()
  set_content_attachment_drag_data({ dataTransfer: transfer } as unknown as DragEvent, data)
  return transfer
}

function start_folder_drag(folder: string, file_names?: string[]) {
  const transfer = fake_data_transfer()
  set_content_folder_drag_data({ dataTransfer: transfer } as unknown as DragEvent, folder, file_names)
  return transfer
}

describe('drag payload permissions', () => {
  // Both payloads can be dropped on either kind of target: the stml editor
  // asks for 'copy' (it inserts a reference) and the folder rows ask for 'move'
  // (they relocate files). A payload whose effectAllowed omits either one gets
  // its drop cancelled by the browser — a "not-allowed" cursor and no drop event
  // at all. That is silent and easy to reintroduce: it has happened to both
  // payloads, the attachment one when it was plain 'copy'.
  const payloads = [
    ['attachment', () => start_attachment_drag({ file_name: 'a.png', is_image: true, url: '/a.png' })],
    ['folder', () => start_folder_drag('cards')],
  ] as const

  it.each(payloads)('lets a %s drag be inserted into the editor and moved onto a row', (_name, start) => {
    // effectAllowed is camelCase; compare case-insensitively so this asserts the
    // permitted effects rather than the spelling.
    expect(start().effectAllowed.toLowerCase()).toBe('copymove')
  })

  it.each(payloads.flatMap(([name, start]) => (['copy', 'move'] as const).map(effect => [`${name} → ${effect}`, start, effect] as const)))(
    'permits %s',
    (_case, start, effect) => {
      expect(start().effectAllowed.toLowerCase()).toContain(effect)
    },
  )

  it('leaves the effect unset when there is no data transfer', () => {
    expect(() => set_content_folder_drag_data({ dataTransfer: null } as unknown as DragEvent, 'cards')).not.toThrow()
    expect(() => set_content_attachment_drag_data({ dataTransfer: null } as unknown as DragEvent, { file_name: 'a.png', is_image: true, url: '/a.png' })).not.toThrow()
  })
})

describe('folder drag payload', () => {
  it('round-trips the folder path', () => {
    const transfer = start_folder_drag('cards/sub')

    expect(transfer.getData(content_folder_drag_type)).toBe(JSON.stringify({ folder: 'cards/sub', file_names: undefined }))
    expect(get_content_folder_drag_data(transfer as unknown as DataTransfer)).toEqual({
      folder: 'cards/sub',
      file_names: undefined,
    })
  })

  it('carries the dragged file names when a multi-selection moves', () => {
    const transfer = start_folder_drag('cards', ['other/a.png', 'other/b.png'])

    expect(get_content_folder_drag_data(transfer as unknown as DataTransfer)?.file_names)
      .toEqual(['other/a.png', 'other/b.png'])
  })

  it('omits an empty file-name list rather than sending an empty array', () => {
    expect(get_content_folder_drag_data(start_folder_drag('cards', []) as unknown as DataTransfer))
      .toEqual({ folder: 'cards', file_names: undefined })
  })

  it('rejects the retired raw folder path payload', () => {
    const transfer = fake_data_transfer()
    transfer.setData(content_folder_drag_type, 'cards')

    expect(get_content_folder_drag_data(transfer as unknown as DataTransfer)).toBeNull()
  })

  it('rejects a JSON payload with an invalid folder path', () => {
    const transfer = fake_data_transfer()
    transfer.setData(content_folder_drag_type, '{"folder":42}')

    expect(get_content_folder_drag_data(transfer as unknown as DataTransfer)).toBeNull()
  })

  it('returns null when nothing of its type was set', () => {
    expect(get_content_folder_drag_data(fake_data_transfer() as unknown as DataTransfer)).toBeNull()
    expect(get_content_folder_drag_data(null)).toBeNull()
  })
})

describe('attachment drag payload', () => {
  it('keeps a private file with a denied URL in the shared drag and reference flow', () => {
    const file = attachment({ file_name: 'docs/secret.pdf.good', is_private: true, is_image: false, url: null })
    const data = get_content_attachment_drag_data(start_attachment_drag(file) as unknown as DataTransfer)
    expect(data).toMatchObject({ file_name: file.file_name, is_image: false, url: null })
    expect(content_attachment_stml(data!)).toBe('<file-card src="att://docs/secret.pdf.good" />')
  })

  it('round-trips the file identity and its image flag', () => {
    const file = attachment({ file_name: 'note.txt', is_image: false })

    expect(get_content_attachment_drag_data(start_attachment_drag(file) as unknown as DataTransfer))
      .toEqual({ file_name: 'note.txt', is_image: false, url: '/objects/solo.png', file_names: undefined })
  })

  it('carries a multi-selection', () => {
    const transfer = start_attachment_drag({ file_name: 'a.png', is_image: true, url: '/a.png', file_names: ['a.png', 'b.png'] })

    expect(get_content_attachment_drag_data(transfer as unknown as DataTransfer)?.file_names).toEqual(['a.png', 'b.png'])
  })

  it('rejects a payload missing the parts a drop needs', () => {
    const transfer = fake_data_transfer()
    transfer.setData(content_attachment_drag_type, JSON.stringify({ file_name: 'a.png' }))

    expect(get_content_attachment_drag_data(transfer as unknown as DataTransfer)).toBeNull()
  })
})

describe('selection expansion into HTML cards', () => {
  it.each([
    ['folder', ['<file-card src="att://讲义.pdf" />', '<file-card src="att://Album" />', '<file-card src="att://empty" />'], []],
    ['files', ['<file-card src="att://讲义.pdf" />', '<image-card src="att://Album/2.png" />', '<image-card src="att://Album/10.png" />', '<file-card src="att://Album/notes.txt" />'], ['empty']],
    ['images', ['<file-card src="att://讲义.pdf" />', '<image-card src="att://Album/2.png" />', '<image-card src="att://Album/10.png" />'], ['empty']],
  ] as const)('applies %s mode to all folders without including subfolders or filtering explicit files', (mode, lines, empty_folders) => {
    const files = ['讲义.pdf', 'Album/10.png', 'Album/2.png', 'Album/notes.txt', 'Album/sub/child.png', 'empty/sub/photo.jpg', 'Album-old/photo.png']
      .map(file_name => ({ file_name, is_image: /\.(?:png|jpg)$/.test(file_name) }))
    const selection = resolve_stml_selection(['讲义.pdf', 'album', 'empty'], files, ['Album', 'empty'])
    expect(content_selection_stml(selection, files, mode, false).stml).toBe(lines.join(''))
    expect(content_selection_stml(selection, files, mode, true)).toEqual({ stml: `<carousel>${lines.join('')}</carousel>`, items: lines, empty_folders })
  })

  it('wraps the expanded unique items rather than the selected row count', () => {
    const files = [{ file_name: 'album/a.png', is_image: true }, { file_name: 'album/b.txt', is_image: false }]
    const selection = resolve_stml_selection(['album', 'album/a.png', 'ALBUM/A.PNG'], files, ['album'])
    expect(content_selection_stml(selection, files, 'files', true)).toEqual({
      stml: '<carousel><image-card src="att://album/a.png" /><file-card src="att://album/b.txt" /></carousel>',
      items: ['<image-card src="att://album/a.png" />', '<file-card src="att://album/b.txt" />'],
      empty_folders: [],
    })
    expect(content_selection_stml(selection, files, 'images', true)).toEqual({ stml: '<image-card src="att://album/a.png" />', items: ['<image-card src="att://album/a.png" />'], empty_folders: [] })
    expect(content_selection_stml([{ path: 'empty', kind: 'folder' }], files, 'files', true)).toEqual({ stml: '', items: [], empty_folders: ['empty'] })
  })
})

it('separates referencing from moving and rejects stale or foreign workspace drops', () => {
  const values = new Map<string, string>()
  const event = { dataTransfer: { setData: (key: string, value: string) => values.set(key, value), getData: (key: string) => values.get(key) } } as unknown as DragEvent
  const node = { id: 1, version: 'v1', path: 'a' }
  const drag = start_workspace_drag(event, [{ ... node, movable: false }])
  expect(workspace_drop(event, drag, [node], false)).toEqual([node])
  expect(workspace_drop(event, drag, [node], true)).toEqual([])
  expect(workspace_drop(event, drag, [{ ... node, id: 2 }], false)).toEqual([])
  expect(workspace_drop(event, drag, [{ ... node, version: 'v2' }], false)).toEqual([])
  const next = start_workspace_drag(event, [{ ... node, movable: true }])
  expect(workspace_drop(event, drag, [node], false)).toEqual([])
  expect(workspace_drop(event, next, [node], true)).toEqual([node])
})
