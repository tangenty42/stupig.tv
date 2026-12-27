import { error_policy_schema } from '@shared/content-workspace'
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
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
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
  const limit = settings.app.content.attachment.workspace.batchLimit

  await expect(upload.start(entries(limit + 1))).rejects.toThrow(`一次最多选择 ${limit} 个文件，请分批上传`)
  expect(upload.preparations.value).toEqual([])
  expect(begin_upload_batch).not.toHaveBeenCalled()
})

it('admits a selection of exactly the batch limit', async () => {
  const upload = admission()
  const limit = settings.app.content.attachment.workspace.batchLimit

  await upload.start(entries(limit))

  expect(begin_upload_batch).toHaveBeenCalledOnce()
  expect(begin_upload_batch.mock.calls[0]![0].entries).toHaveLength(limit)
  expect(upload.preparations.value).toEqual([])
})

it('keeps the chosen directory through conflict, privacy confirmation and a lost reply', async () => {
  const upload = admission()
  const entry = { ... entries(1)[0]!, file_name: 'current/docs/album/a.txt', selection_root: 'current/docs/album', destination_id: 17 }
  const digest = 'a'.repeat(64)
  begin_upload_batch
    .mockRejectedValueOnce({ code: 'BATCH_REJECTED', details: { items: [{ item: 0, category: 'name_conflict' }], valid_count: 0 } })
    .mockRejectedValueOnce({ code: 'PRIVACY_CONFIRMATION', details: { changes: [], digest } })
    .mockRejectedValueOnce(new Error('reply lost'))
  await upload.start([entry], - 3)
  entry.destination_id = 19
  entry.file_name = 'current/moved/album/a.txt'
  await upload.submit(error_policy_schema.parse({ name_conflict: 'suffix' }))
  await upload.confirm_privacy()
  expect(upload.admission_error.value).toBe('上传受理结果待确认')
  await upload.submit()
  const requests = begin_upload_batch.mock.calls.map(([request]) => request)
  expect(requests).toHaveLength(4)
  for (const request of requests)
    expect(request).toMatchObject({ current_id: - 3, entries: [{ destination_id: 17, path: 'current/docs/album/a.txt', selection_root: 'current/docs/album' }] })
  expect(new Set(requests.map(request => request.request_id)).size).toBe(3)
  expect(requests[2]).toMatchObject({ privacy_digest: digest, on_error: { by_item: { 0: { name_conflict: 'suffix' } } } })
  expect(requests[3]).toEqual(requests[2])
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

it.each([400, 409])('releases a refused batch (%s) for cancellation or a new selection', async (status) => {
  const upload = admission()
  const refused = Object.assign(new Error('受理被拒绝'), { status })
  begin_upload_batch.mockRejectedValueOnce(refused).mockRejectedValueOnce(refused)
  await upload.start(entries(2))
  expect(upload.preparations.value.map(item => item.phase)).toEqual(['failed', 'failed'])
  expect(upload.admission_error.value).toBe('受理被拒绝')
  expect(upload.can_cancel_preparation.value).toBe(true)
  await upload.start(entries(1))
  expect(begin_upload_batch.mock.calls[1]![0].request_id).not.toBe(begin_upload_batch.mock.calls[0]![0].request_id)
  upload.cancel_preparation()
  expect(upload.preparations.value).toEqual([])
  expect(upload.admission_error.value).toBe('')
  await upload.submit()
  expect(begin_upload_batch).toHaveBeenCalledTimes(2)
  await upload.start(entries(1))
  expect(begin_upload_batch).toHaveBeenCalledTimes(3)
})

it.each([401, 503])('retains the original receipt if retrying a rejection gets an uncertain response (%s)', async (status) => {
  const upload = admission()
  const response = deferred<never>()
  begin_upload_batch.mockRejectedValueOnce({ statusCode: 409 }).mockReturnValueOnce(response.promise)
  await upload.start(entries(1))
  expect(upload.can_cancel_preparation.value).toBe(true)
  const retry = upload.submit()
  expect(upload.can_cancel_preparation.value).toBe(false)
  expect(upload.admission_error.value).toBe('')
  expect(upload.preparations.value[0]?.phase).toBe('admitting')
  await expect(upload.start(entries(1))).rejects.toThrow('请先处理上一批上传的受理结果')
  response.reject({ status })
  await retry
  expect(upload.admission_error.value).toBe('上传受理结果待确认')
  upload.cancel_preparation()
  await expect(upload.start(entries(1))).rejects.toThrow('请先处理上一批上传的受理结果')
  await upload.submit()
  expect(begin_upload_batch).toHaveBeenCalledTimes(3)
  expect(new Set(begin_upload_batch.mock.calls.map(([request]) => request.request_id)).size).toBe(1)
})
