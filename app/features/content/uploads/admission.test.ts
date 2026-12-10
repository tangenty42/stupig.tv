import { settings } from '@shared/settings'
import { beforeEach, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'
import { createContentUploadAdmission } from './admission'

vi.stubGlobal('ref', ref)
vi.stubGlobal('computed', computed)

const begin_upload_batch = vi.fn()
let epoch = 1

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function admission() {
  return createContentUploadAdmission(24, {
    begin_upload_batch,
    snapshot_epoch: () => epoch,
    attach: vi.fn(async () => {}),
    is_paused: () => false,
    resume: vi.fn(async () => true),
  })
}

function entries(count: number) {
  return Array.from({ length: count }, (_, index) => {
    const file_name = `file-${index}.txt`
    return { file: new File(['abc'], file_name), file_name }
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  epoch = 1
  begin_upload_batch.mockResolvedValue({ accepted: [], sessions: [], skipped: [], renamed: [] })
})

it('refuses a selection larger than the workspace batch limit before preparing anything', async () => {
  const upload = admission()
  const limit = settings.app.content.workspace.batchLimit

  await expect(upload.start(entries(limit + 1))).rejects.toThrow(`一次最多选择 ${limit} 个文件，请分批上传`)
  expect(upload.preparations.value).toEqual([])
  expect(begin_upload_batch).not.toHaveBeenCalled()
})

it('admits a selection of exactly the batch limit', async () => {
  const upload = admission()
  const limit = settings.app.content.workspace.batchLimit

  await upload.start(entries(limit))

  expect(begin_upload_batch).toHaveBeenCalledOnce()
  expect(begin_upload_batch.mock.calls[0]![0].entries).toHaveLength(limit)
  expect(upload.preparations.value).toEqual([])
})

it('refuses a second selection while the first one is still being admitted', async () => {
  const response = deferred<{ accepted: never[], sessions: never[], skipped: never[], renamed: never[] }>()
  begin_upload_batch.mockReturnValueOnce(response.promise)
  const upload = admission()

  const first = upload.start(entries(1))
  await expect(upload.start(entries(1))).rejects.toThrow('正在处理所选文件，请稍后再试')

  response.resolve({ accepted: [], sessions: [], skipped: [], renamed: [] })
  await first
  expect(begin_upload_batch).toHaveBeenCalledOnce()
})
