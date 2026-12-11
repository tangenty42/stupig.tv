import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { load_aliyun_oss_config } from '@config/loader'
import { ApiError } from '@server/errors/ApiError'
import { create_aliyun_oss } from '@server/lib/aliyun-oss'
import { InvalidOssAsset, oss_asset_prefix as prefix, read_oss_asset_files } from '@server/lib/oss-asset-manifest'
import { create_oss_inventory } from '@server/lib/oss-inventory'

const asset_types: ReadonlyMap<string, string> = new Map([
  ['.svg', 'image/svg+xml'], ['.png', 'image/png'], ['.apng', 'image/apng'],
  ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.gif', 'image/gif'],
  ['.webp', 'image/webp'], ['.avif', 'image/avif'], ['.ico', 'image/x-icon'],
  ['.bmp', 'image/bmp'], ['.tif', 'image/tiff'], ['.tiff', 'image/tiff'],
  ['.pdf', 'application/pdf'], ['.json', 'application/json'],
  ['.css', 'text/css'], ['.js', 'text/javascript'], ['.woff', 'font/woff'], ['.woff2', 'font/woff2'],
])

class StaticSyncError extends Error {}

type Storage = Pick<ReturnType<typeof create_aliyun_oss>, 'head_object' | 'put_object' | 'require_versioning' | 'soft_delete_object'>
  & Pick<ReturnType<typeof create_oss_inventory>, 'list_page'>
interface LocalAsset { body: Buffer, etag: string }

export async function read_static_assets(directory: string) {
  const files = new Map<string, LocalAsset>()
  for (const { key, path } of await read_oss_asset_files(directory)) {
    const body = await readFile(path)
    files.set(key, { body, etag: createHash('md5').update(body).digest('hex') })
  }
  return files
}

async function current_keys(storage: Storage) {
  const keys = new Set<string>()
  let after = ''
  while (true) {
    const page = await storage.list_page(after, 100, prefix)
    for (const { key } of page.objects) {
      if (! key.startsWith(prefix) || keys.has(key))
        throw new StaticSyncError('Unexpected object in OSS assets/ listing')
      keys.add(key)
    }
    if (! page.truncated)
      return keys
    const last = page.objects.at(- 1)
    if (! last)
      throw new StaticSyncError('OSS assets/ listing did not advance')
    after = last.key
  }
}

export async function sync_static_assets(local: Map<string, LocalAsset>, storage: Storage, apply: boolean, report: (plan: { upload: string[], remove: string[], unchanged: number }) => void, keep_extra = false) {
  if (! local.size || [... local.keys()].some(key => ! key.startsWith(prefix)))
    throw new StaticSyncError('Expected a nonempty local assets/ snapshot')
  const existing = await current_keys(storage)
  const upload: string[] = []
  for (const key of [... local.keys()].sort()) {
    const file = local.get(key)!
    const current = existing.has(key) ? await storage.head_object(key) : undefined
    if (current?.etag.toLowerCase() !== file.etag || current.size !== file.body.length)
      upload.push(key)
  }
  const remove = keep_extra ? [] : [... existing].filter(key => ! local.has(key))
  report({ upload, remove, unchanged: local.size - upload.length })
  if (! apply || (! upload.length && ! remove.length))
    return

  await storage.require_versioning()
  const deletion_candidates = []
  for (const key of remove)
    deletion_candidates.push({ key, identity: await storage.head_object(key) })
  for (const key of upload) {
    const file = local.get(key)!
    const receipt = await storage.put_object(key, file.body, asset_types.get(extname(key).toLowerCase()) ?? null)
    if (receipt.etag.toLowerCase() !== file.etag)
      throw new StaticSyncError(`OSS upload checksum mismatch: ${JSON.stringify(key)}`)
  }
  for (const { key, identity } of deletion_candidates) {
    if (! isDeepStrictEqual(await storage.head_object(key), identity))
      throw new StaticSyncError(`OSS object changed during sync: ${JSON.stringify(key)}`)
    await storage.soft_delete_object(key)
  }
  const final = await current_keys(storage)
  if ([... local.keys()].some(key => ! final.has(key)) || (! keep_extra && ! isDeepStrictEqual(final, new Set(local.keys()))))
    throw new StaticSyncError('OSS assets/ listing differs from the source after sync; run the preview again')
}

export async function sync_assets_main(args = process.argv.slice(2)) {
  const { values } = parseArgs({ args, options: { 'dry-run': { type: 'boolean' }, 'keep-extra': { type: 'boolean' }, 'help': { type: 'boolean' } } })
  if (values.help) {
    console.log('pnpm storage:sync-assets:dev | pnpm storage:sync-assets:prod [--dry-run] [--keep-extra]\n--dry-run: preview changes without writing to OSS.\n--keep-extra: keep objects needed by previous releases.\nNo flag: upload changed files and soft-delete extra current objects under assets/.')
    return
  }
  const dry_run = values['dry-run'] === true
  const environment = process.env.NODE_ENV
  const bucket = environment === 'production' ? 'stupig-static' : 'stupig-static-dev'
  const origin = `https://${bucket}.oss.tangenty.cn`
  const files = await read_static_assets(resolve(import.meta.dirname, '../../public/assets'))
  if (! files.size) {
    console.log(`No local assets for ${origin}/${prefix}; skipped sync.`)
    return
  }
  const config = load_aliyun_oss_config()
  if (! config || config.bucket !== bucket || new URL(config.publicBaseUrl).href !== `${origin}/`
    || config.region !== 'oss-cn-shenzhen' || new URL(config.endpoint).href !== 'https://oss-cn-shenzhen.aliyuncs.com/') {
    throw new StaticSyncError('Configured OSS destination does not match the selected static bucket')
  }
  const storage = { ... create_oss_inventory(config), ... create_aliyun_oss(config) }
  await sync_static_assets(files, storage, ! dry_run, (plan) => {
    console.log(JSON.stringify({ mode: dry_run ? 'preview' : 'apply', target: `${origin}/${prefix}`, ... plan }, null, 2))
  }, values['keep-extra'])
  if (! dry_run)
    console.log('OSS assets/ sync complete.')
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  sync_assets_main().catch((error: unknown) => {
    // SDK error messages can include signed request details.
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (error instanceof StaticSyncError || error instanceof InvalidOssAsset || error instanceof ApiError)
      console.error(error.message)
    else
      console.error('OSS assets/ sync failed', typeof code === 'string' && /^[\w-]+$/.test(code) ? code : '')
    process.exitCode = 1
  })
}
