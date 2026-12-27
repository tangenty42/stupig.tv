import type { ContentAttachment } from '@shared/types/content'
import { expect, it, vi } from 'vitest'
import { create_upload_completion_context, editor_uploads } from './completion'

const attachment = { id: 9 } as ContentAttachment
it('rechecks deferred inserts against the initiating editor and reports expired writes once per batch', () => {
  const queue: (() => void)[] = []
  const failed = vi.fn()
  const insert = vi.fn(() => true)
  let current = true
  let writable = true
  const file = { ... attachment, file_name: 'docs/a.txt', is_image: false }
  const picks = editor_uploads([{ file_name: file.file_name, file: new File(['a'], 'a.txt') }], insert, {
    current: () => current, writable: () => writable, failed, schedule: action => queue.push(action),
  })
  picks[0]!.on_landed(file)
  queue.shift()!()
  expect(insert).toHaveBeenCalledExactlyOnceWith('<file-card src="att-id://9" />', file)
  picks[0]!.on_landed(file)
  picks[0]!.on_landed(file)
  writable = false
  for (const action of queue.splice(0))
    action()
  expect(failed).toHaveBeenCalledOnce()
  writable = true
  picks[0]!.on_landed(file)
  current = false
  queue.shift()!()
  expect(insert).toHaveBeenCalledOnce()
})

it('delivers once only to a live originating editor context', () => {
  const context = create_upload_completion_context()
  const inserted = vi.fn()
  const landed = context.bind(inserted)
  landed(attachment)
  landed(attachment)
  expect(inserted).toHaveBeenCalledOnce()
  const late = context.bind(inserted)
  context.dispose()
  late(attachment)
  context.bind(inserted)(attachment)
  expect(inserted).toHaveBeenCalledOnce()
})

it('invalidates old identity tickets while allowing the next editor identity', () => {
  const context = create_upload_completion_context()
  const old = vi.fn()
  const next = vi.fn()
  const late = context.bind(old)
  context.reset()
  context.bind(next)(attachment)
  late(attachment)
  expect(old).not.toHaveBeenCalled()
  expect(next).toHaveBeenCalledOnce()
})
