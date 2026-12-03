import type { Plugin } from 'esbuild'
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { builtinModules } from 'node:module'
import { dirname, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { build, version } from 'esbuild'
import { migration_script_names, sha256 } from './catalog'
import { package_native_runtime, sharp_tag } from './native'

const project_root = resolve(import.meta.dirname, '../..')
const archive_cutover = '20261130120000_content_html_archive.ts'
const frozen_cutover_modules = {
  name: 'frozen-cutover-modules',
  setup(bundle) {
    const parser_directory = resolve(project_root, 'prototypes/story-html/src')
    const shared_directory = resolve(project_root, 'server/shared')
    const frozen_modules = [
      ... ['card-spacing', 'core', 'front-matter', 'pre-layout', 'prose-spacing', 'references', 'source-format', 'table-spans', 'tag-layout'].map(name => resolve(parser_directory, name)),
      ... ['content-html-view', 'content-story-html'].map(name => resolve(shared_directory, name)),
    ]
    const snapshots = new Map(frozen_modules.map(path => [`${path}.ts`, `${path}.cutover-20261130.ts`]))

    // Keep the Markdown renderer used to build the applied cutover artifact.
    // Store that source as text and resolve its imports from the original module directory.
    const renderer_directory = resolve(project_root, 'app/features/content/markdown/render')
    const renderer_snapshots = resolve(project_root, 'prototypes/story-html/migration/render-cutover-20261130')
    for (const name of ['code-blocks.ts', 'html-wrappers.ts', 'images.ts', 'link-cards.ts', 'sanitize.ts'])
      snapshots.set(resolve(renderer_directory, name), resolve(renderer_snapshots, `${name}.txt`))

    // Direct imports of cutover snapshots resolve to their original module identities in the bundle.
    bundle.onResolve({ filter: /\.cutover-20261130\.ts$/ }, ({ path, resolveDir }) => {
      const original = resolve(resolveDir, path.replace(/\.cutover-20261130\.ts$/, '.ts'))
      if (snapshots.has(original))
        return { path: original }
    })
    bundle.onLoad({ filter: /\.ts$/ }, async ({ path }) => {
      const snapshot = snapshots.get(path)
      if (! snapshot)
        return
      return {
        contents: await readFile(snapshot, 'utf8'),
        loader: 'ts',
        resolveDir: dirname(path),
      }
    })
  },
} satisfies Plugin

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
  const names = migration_script_names(await readdir(dir))
  const scripts = []
  for (const filename of names) {
    // stdin + a fixed sourcefile make byte identity independent of checkout/output paths.
    const source = await readFile(resolve(dir, filename), 'utf8')
    const result = await build({
      ... maintenance_build_options,
      absWorkingDir: project_root,
      stdin: { contents: source, resolveDir: dir, sourcefile: `migrations/${filename}`, loader: 'ts' },
      write: false,
      metafile: true,
      legalComments: 'none',
      minify: true,
      // Keep the applied artifact's module identity while live HTML support evolves.
      plugins: filename === archive_cutover ? [frozen_cutover_modules] : [],
    })
    for (const item of Object.values(result.metafile!.outputs).flatMap(item => item.imports)) {
      if (item.external && ! item.path.startsWith('node:') && ! builtinModules.includes(item.path) && ! ['proxy-agent', 'sharp'].includes(item.path))
        throw new Error(`迁移脚本仍依赖未打包模块：${filename}`)
    }
    const needs_sharp = Object.values(result.metafile!.outputs).some(item => item.imports.some(imported => imported.path === 'sharp'))
    const bytes = needs_sharp ? Buffer.concat([Buffer.from(`// migration-native-sharp:${await sharp_tag()}\n`), result.outputFiles[0]!.contents]) : result.outputFiles[0]!.contents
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
