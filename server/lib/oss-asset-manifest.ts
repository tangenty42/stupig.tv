import { lstat, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'

export const oss_asset_prefix = 'assets/'
export class InvalidOssAsset extends Error {}

export interface OssAsset { key: string, size: number }
interface OssAssetFile extends OssAsset { path: string }

export async function read_oss_asset_files(directory: string) {
  const files: OssAssetFile[] = []
  async function walk(path: string, parent: string) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (parent === oss_asset_prefix && entry.name === '.gitkeep' && entry.isFile())
        continue
      const key = `${parent}${entry.name}`
      const child = resolve(path, entry.name)
      if (entry.isDirectory()) {
        await walk(child, `${key}/`)
        continue
      }
      if (! entry.isFile())
        throw new InvalidOssAsset(`Only regular files are allowed: ${JSON.stringify(key)}`)
      if (key.length > 512 || /[^\w!./-]/.test(key))
        throw new InvalidOssAsset(`Invalid OSS asset key: ${JSON.stringify(key)}`)
      const stat = await lstat(child)
      if (! stat.isFile())
        throw new InvalidOssAsset(`Only regular files are allowed: ${JSON.stringify(key)}`)
      files.push({ key, size: stat.size, path: child })
    }
  }
  if (! (await lstat(directory)).isDirectory())
    throw new InvalidOssAsset('public/assets must be a directory')
  await walk(directory, oss_asset_prefix)
  return files.sort((a, b) => {
    if (a.key === b.key)
      return 0
    return a.key < b.key ? - 1 : 1
  })
}

// Source runs read the checkout. Nitro replaces this module with the built manifest.
export async function load_oss_asset_manifest(directory = resolve(process.cwd(), 'public/assets')): Promise<readonly OssAsset[]> {
  const files = await read_oss_asset_files(directory)
  return files.map(({ key, size }) => ({ key, size }))
}
