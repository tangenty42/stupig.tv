import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { load_oss_asset_manifest } from '@server/lib/oss-asset-manifest'
import { expect, it, vi } from 'vitest'
import { read_static_assets, sync_static_assets } from './sync-assets'

function image(text: string) {
  const body = Buffer.from(text)
  return { body, etag: createHash('md5').update(body).digest('hex') }
}

function fixture() {
  const remote = new Map([
    ['assets/good!.svg', image('same')],
    ['assets/old.svg', image('old')],
    ['assets/wordmarks/logo.svg', image('before')],
    ['avatar/user.webp', image('unrelated')],
    ['imgs/legacy.svg', image('legacy')],
  ])
  const local = new Map([
    ['assets/good!.svg', image('same')],
    ['assets/new.svg', image('new')],
    ['assets/wordmarks/logo.svg', image('after')],
  ])
  const storage = {
    list_page: vi.fn(async (after: string, _limit: number, prefix?: string) => {
      const keys = [... remote.keys()].filter(key => key.startsWith(prefix ?? '') && key > after).sort()
      const objects = keys.slice(0, 2).map(key => ({ key, size: remote.get(key)!.body.length, modified_at: new Date(0) }))
      return { objects, truncated: keys.length > objects.length }
    }),
    head_object: vi.fn(async (key: string) => {
      const file = remote.get(key)!
      return { size: file.body.length, etag: file.etag, version_id: file.etag }
    }),
    put_object: vi.fn(async (key: string, body: Uint8Array, _mime: string | null) => {
      const file = image(Buffer.from(body).toString())
      remote.set(key, file)
      return { etag: file.etag, version_id: file.etag }
    }),
    require_versioning: vi.fn(async () => {}),
    soft_delete_object: vi.fn(async (key: string) => {
      remote.delete(key)
      return { delete_marker_version_id: 'marker' }
    }),
  }
  return { remote, local, storage, report: vi.fn() }
}

it('uses the same nested files for sync and the release manifest, with no manual registration', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sync-assets-'))
  try {
    await writeFile(join(directory, '.gitkeep'), '')
    await expect(load_oss_asset_manifest(directory)).resolves.toEqual([])
    await mkdir(join(directory, 'wordmarks'))
    await writeFile(join(directory, 'wordmarks', 'logo.svg'), 'wordmark')
    await writeFile(join(directory, 'good!.svg'), 'texture')
    await expect(read_static_assets(directory)).resolves.toEqual(new Map([
      ['assets/good!.svg', image('texture')], ['assets/wordmarks/logo.svg', image('wordmark')],
    ]))
    await expect(load_oss_asset_manifest(directory)).resolves.toEqual([
      { key: 'assets/good!.svg', size: 7 }, { key: 'assets/wordmarks/logo.svg', size: 8 },
    ])
    await writeFile(join(directory, 'invalid name.svg'), '')
    await expect(read_static_assets(directory)).rejects.toThrow('Invalid OSS asset key')
    await expect(load_oss_asset_manifest(directory)).rejects.toThrow('Invalid OSS asset key')
  }
  finally {
    await rm(directory, { recursive: true })
  }
})

it('reports changes across pages without mutating in preview mode', async () => {
  const { local, storage, report } = fixture()
  await sync_static_assets(local, storage, false, report)
  expect(storage.list_page.mock.calls).toEqual([['', 100, 'assets/'], ['assets/old.svg', 100, 'assets/']])
  expect(report).toHaveBeenCalledWith({ upload: ['assets/new.svg', 'assets/wordmarks/logo.svg'], remove: ['assets/old.svg'], unchanged: 1 })
  expect(storage.require_versioning).not.toHaveBeenCalled()
  expect(storage.put_object).not.toHaveBeenCalled()
  expect(storage.soft_delete_object).not.toHaveBeenCalled()
})

it('uploads changed bytes before soft-deleting extras and does nothing on a matching retry', async () => {
  const { remote, local, storage, report } = fixture()
  await sync_static_assets(local, storage, true, report)
  expect(storage.put_object.mock.calls).toEqual([
    ['assets/new.svg', local.get('assets/new.svg')!.body, 'image/svg+xml'],
    ['assets/wordmarks/logo.svg', local.get('assets/wordmarks/logo.svg')!.body, 'image/svg+xml'],
  ])
  expect(storage.require_versioning.mock.invocationCallOrder[0]!).toBeLessThan(storage.put_object.mock.invocationCallOrder[0]!)
  expect(storage.put_object.mock.invocationCallOrder[1]!).toBeLessThan(storage.soft_delete_object.mock.invocationCallOrder[0]!)
  expect(storage.soft_delete_object).toHaveBeenCalledExactlyOnceWith('assets/old.svg')
  expect(remote.get('avatar/user.webp')).toEqual(image('unrelated'))
  expect(remote.get('imgs/legacy.svg')).toEqual(image('legacy'))
  await sync_static_assets(local, storage, true, report)
  expect(report).toHaveBeenLastCalledWith({ upload: [], remove: [], unchanged: 3 })
  expect(storage.put_object).toHaveBeenCalledTimes(2)
  expect(storage.soft_delete_object).toHaveBeenCalledTimes(1)
})

it('leaves extras in place if a write fails or the bucket lacks versioning', async () => {
  const failed = fixture()
  failed.storage.put_object.mockRejectedValueOnce(new Error('upload failed'))
  await expect(sync_static_assets(failed.local, failed.storage, true, failed.report)).rejects.toThrow('upload failed')
  expect(failed.storage.soft_delete_object).not.toHaveBeenCalled()

  const unversioned = fixture()
  unversioned.storage.require_versioning.mockRejectedValueOnce(new Error('versioning disabled'))
  await expect(sync_static_assets(unversioned.local, unversioned.storage, true, unversioned.report)).rejects.toThrow('versioning disabled')
  expect(unversioned.storage.put_object).not.toHaveBeenCalled()
  expect(unversioned.storage.soft_delete_object).not.toHaveBeenCalled()
})

it('keeps extras from previous releases when publishing', async () => {
  const { remote, local, storage, report } = fixture()
  await sync_static_assets(local, storage, true, report, true)
  expect(report).toHaveBeenCalledWith({ upload: ['assets/new.svg', 'assets/wordmarks/logo.svg'], remove: [], unchanged: 1 })
  expect(storage.soft_delete_object).not.toHaveBeenCalled()
  expect(remote.get('assets/old.svg')).toEqual(image('old'))
})

it('rejects objects outside assets/ and leaves a concurrently changed object in place', async () => {
  const outside = fixture()
  outside.storage.list_page.mockResolvedValueOnce({ objects: [{ key: 'avatar/user.webp', size: 1, modified_at: new Date() }], truncated: false })
  await expect(sync_static_assets(outside.local, outside.storage, true, outside.report)).rejects.toThrow('Unexpected object')
  expect(outside.storage.put_object).not.toHaveBeenCalled()

  const changed = fixture()
  const put = changed.storage.put_object.getMockImplementation()!
  changed.storage.put_object.mockImplementationOnce((... args) => {
    changed.remote.set('assets/old.svg', image('concurrent update'))
    return put(... args)
  })
  await expect(sync_static_assets(changed.local, changed.storage, true, changed.report)).rejects.toThrow('changed during sync')
  expect(changed.storage.soft_delete_object).not.toHaveBeenCalled()
})
