import type { Plugin, PluginBuild } from 'esbuild'
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { builtinModules } from 'node:module'
import { basename, dirname, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { gunzipSync } from 'node:zlib'
import { build, version } from 'esbuild'
import { frozen_archive_cutover, migration_script_names, revised_stml_cutover, sha256 } from './catalog'
import { package_native_runtime, sharp_tag } from './native'

const project_root = resolve(import.meta.dirname, '../..')
const stml_sources = resolve(project_root, 'packages/stml/src')
const cutover_stml_paths = resolve(project_root, 'prototypes/story-html/src')
const frozen_player_urls = '20261202134000_content_https_player_urls.ts'
const frozen_archive_checksum = 'a5523562ced85933d71fb229d4fc35754b0ae6a287f5f98de4e85ae5c0f3de80'
const frozen_archive_source_bundle_checksum = '7d6c868b9a7a08a6671d37771516f88c8c4b029258cd49505cf3d7d01582e6ea'

function load_frozen_sources(bundle: PluginBuild, snapshots: ReadonlyMap<string, string>) {
  bundle.onLoad({ filter: /\.m?ts$/ }, async ({ path }) => {
    const snapshot = snapshots.get(path.replace(/\.mts$/u, '.ts'))
    if (! snapshot)
      return
    return {
      contents: await readFile(snapshot, 'utf8'),
      loader: 'ts',
      resolveDir: dirname(path),
    }
  })
}

function preserve_cutover_stml_paths(bundle: PluginBuild, resolve_tag_layout_natively = false) {
  // Keep the original esbuild module identities when a frozen bundle meets
  // a relocated STML source or a new workspace import.
  bundle.onResolve({ filter: /^(?:\.|@stupig\/stml(?:\/|$))/ }, ({ path, resolveDir }) => {
    if (path === '@stupig/stml')
      return { path: resolve(cutover_stml_paths, 'core.mts') }
    if (path.startsWith('@stupig/stml/'))
      return { path: resolve(cutover_stml_paths, `${path.slice('@stupig/stml/'.length)}.mts`) }

    const target = resolve(resolveDir, path)
    if (dirname(target) === cutover_stml_paths || dirname(target) === stml_sources) {
      if (resolve_tag_layout_natively && target === resolve(cutover_stml_paths, 'tag-layout.ts'))
        return
      const filename = `${basename(target, '.ts')}.mts`
      return { path: resolve(cutover_stml_paths, filename) }
    }
  })
  bundle.onLoad({ filter: /\.mts$/ }, async ({ path }) => {
    if (dirname(path) === cutover_stml_paths) {
      return {
        contents: await readFile(resolve(stml_sources, `${basename(path, '.mts')}.ts`), 'utf8'),
        loader: 'ts',
        resolveDir: cutover_stml_paths,
      }
    }
  })
}

const frozen_cutover_modules = {
  name: 'frozen-cutover-modules',
  setup(bundle) {
    const shared_directory = resolve(project_root, 'server/shared')
    const frozen_modules = ['card-spacing', 'core', 'front-matter', 'pre-layout', 'prose-spacing', 'references', 'source-format', 'table-spans', 'tag-layout']
    const snapshots = new Map(frozen_modules.map(name => [
      resolve(cutover_stml_paths, `${name}.ts`),
      resolve(stml_sources, `${name}.cutover-20261130.ts`),
    ]))

    // Keep the Markdown renderer used to build the applied cutover artifact.
    // Store that source as text and resolve its imports from the original module directory.
    const renderer_directory = resolve(project_root, 'app/features/content/markdown/render')
    const renderer_snapshots = resolve(project_root, 'prototypes/story-html/migration/render-cutover-20261130')
    for (const name of ['content-html-view.ts', 'content-story-html.ts'])
      snapshots.set(resolve(shared_directory, name), resolve(renderer_snapshots, `${name}.txt`))
    for (const name of ['code-blocks.ts', 'html-wrappers.ts', 'images.ts', 'link-cards.ts', 'sanitize.ts'])
      snapshots.set(resolve(renderer_directory, name), resolve(renderer_snapshots, `${name}.txt`))

    // Direct imports of cutover snapshots resolve to their original module identities in the bundle.
    bundle.onResolve({ filter: /\.cutover-20261130\.ts$/ }, ({ path, resolveDir }) => {
      let original = resolve(resolveDir, path.replace(/\.cutover-20261130\.ts$/, '.ts'))
      if (dirname(original) === stml_sources)
        original = resolve(cutover_stml_paths, basename(original))
      if (snapshots.has(original))
        return { path: original.replace(/\.ts$/u, '.mts') }
    })
    load_frozen_sources(bundle, snapshots)
    preserve_cutover_stml_paths(bundle)
  },
} satisfies Plugin

const frozen_stml_cutover_modules = {
  name: 'frozen-stml-cutover-modules',
  setup(bundle) {
    const directory = resolve(project_root, 'prototypes/story-html/migration/stml-cutover-20261203')
    const paths = [
      'prototypes/story-html/src/card-spacing.ts',
      'prototypes/story-html/src/core.ts',
      'prototypes/story-html/src/front-matter.ts',
      'prototypes/story-html/src/tag-layout.ts',
      'app/features/content/markdown/render/sanitize.ts',
      'server/shared/content-html-view.ts',
      'server/shared/content-story-html.ts',
    ]
    // Preserve the distinct current and older parser modules from this release's bundle.
    load_frozen_sources(bundle, new Map(paths.map(path => [resolve(project_root, path), resolve(directory, `${basename(path)}.txt`)])))
    preserve_cutover_stml_paths(bundle, true)
  },
} satisfies Plugin

const frozen_player_url_modules = {
  name: 'frozen-player-url-modules',
  setup: preserve_cutover_stml_paths,
} satisfies Plugin

const cutover_plugins = new Map<string, Plugin>([
  [frozen_archive_cutover, frozen_cutover_modules],
  [revised_stml_cutover, frozen_stml_cutover_modules],
  [frozen_player_urls, frozen_player_url_modules],
])

async function write_complete(path: string, data: string | Uint8Array) {
  const bytes = Buffer.from(data)
  if (await readFile(path).then(existing => existing.equals(bytes), () => false))
    return
  const temporary = `${path}.${randomUUID()}.tmp`
  await writeFile(temporary, bytes)
  try {
    for (let attempt = 0; ; attempt ++) {
      try {
        await rename(temporary, path)
        return
      }
      catch (error) {
        // Windows may briefly deny replacement while a concurrent planner reads.
        if (await readFile(path).then(existing => existing.equals(bytes), () => false))
          return
        if (attempt >= 20 || ! ['EPERM', 'EACCES', 'EEXIST', 'EBUSY'].includes(String((error as NodeJS.ErrnoException).code)))
          throw error
        await delay(20)
      }
    }
  }
  finally {
    await unlink(temporary).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT')
        throw error
    })
  }
}
export const maintenance_build_options = {
  bundle: true,
  platform: 'node' as const,
  format: 'esm' as const,
  target: 'node24',
  alias: { '~': resolve(project_root, 'app'), '@config': resolve(project_root, 'config/lib'), '@shared': resolve(project_root, 'server/shared'), '@server': resolve(project_root, 'server') },
  banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' },
  external: ['proxy-agent', 'sharp'],
}

/** Bundle each script with its dependency closure; artifact bytes are the durable identity. */
export async function build_migration_scripts(dir: string, output_dir: string) {
  await mkdir(output_dir, { recursive: true })
  const entries = await readdir(dir)
  const names = migration_script_names(entries)
  // Alternate migration chains can reuse a filename without carrying the historical sources.
  const has_cutover_snapshots = resolve(dir) === resolve(project_root, 'migrations') || entries.includes('frozen')
  const scripts = []
  for (const filename of names) {
    const frozen_modules = has_cutover_snapshots ? cutover_plugins.get(filename) : undefined
    const is_frozen_cutover = frozen_modules === frozen_cutover_modules
    const is_stml_cutover = frozen_modules === frozen_stml_cutover_modules
    // stdin + a fixed sourcefile make byte identity independent of checkout/output paths.
    const source = await readFile(resolve(dir, filename), 'utf8')
    const result = await build({
      ... maintenance_build_options,
      absWorkingDir: project_root,
      stdin: { contents: source, resolveDir: dir, sourcefile: `migrations/${filename}`, loader: 'ts' },
      write: false,
      metafile: true,
      legalComments: 'none',
      minifyWhitespace: true,
      minifySyntax: true,
      // Keep cutover receipts independent of esbuild's generated identifier names.
      minifyIdentifiers: ! is_frozen_cutover && ! is_stml_cutover,
      plugins: frozen_modules ? [frozen_modules] : [],
    })
    for (const item of Object.values(result.metafile!.outputs).flatMap(item => item.imports)) {
      if (item.external && ! item.path.startsWith('node:') && ! builtinModules.includes(item.path) && ! ['proxy-agent', 'sharp'].includes(item.path))
        throw new Error(`迁移脚本仍依赖未打包模块：${filename}`)
    }
    const needs_sharp = Object.values(result.metafile!.outputs).some(item => item.imports.some(imported => imported.path === 'sharp'))
    let bytes = Buffer.from(result.outputFiles[0]!.contents)
    if (needs_sharp)
      bytes = Buffer.concat([Buffer.from(`// migration-native-sharp:${await sharp_tag()}\n`), bytes])
    if (is_frozen_cutover) {
      // Keep checking the source closure while replaying the exact bytes used by existing receipts.
      if (sha256(bytes) !== frozen_archive_source_bundle_checksum)
        throw new Error(`冻结迁移源码依赖校验失败：${filename}`)
      bytes = gunzipSync(await readFile(resolve(dir, 'frozen', `${filename.slice(0, - 3)}.mjs.gz`)))
      if (sha256(bytes) !== frozen_archive_checksum)
        throw new Error(`冻结迁移产物校验失败：${filename}`)
    }
    const checksum = sha256(Buffer.from(bytes))
    const artifact = `${filename.slice(0, - 3)}-${checksum}.mjs`
    await write_complete(resolve(output_dir, artifact), bytes)
    scripts.push({ filename, checksum, source_checksum: sha256(source), artifact })
  }
  const manifest = resolve(output_dir, 'manifest.json')
  await write_complete(manifest, `${JSON.stringify({ version: 1, compiler: `esbuild@${version}`, scripts }, null, 2)}\n`)
  return manifest
}

export async function build_maintenance() {
  const output = resolve(project_root, '.output/server/maintenance')
  // Incremental builds must not ship a retired legacy cleanup executable.
  await unlink(resolve(output, 'cleanup.mjs')).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT')
      throw error
  })
  const entries = {
    'migrate.mjs': 'migration/cli.ts',
    'release.mjs': 'deploy/release.ts',
    'storage-inventory.mjs': 'storage/inventory.ts',
  }
  for (const [name, source] of Object.entries(entries)) {
    const outfile = resolve(output, name)
    await mkdir(dirname(outfile), { recursive: true })
    await build({ ... maintenance_build_options, entryPoints: [resolve(project_root, 'scripts', source)], outfile })
  }
  await build_migration_scripts(resolve(project_root, 'migrations'), resolve(output, 'migration-scripts'))
  await package_native_runtime(output)
}
