import type { Plugin } from 'esbuild'
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { builtinModules } from 'node:module'
import { dirname, relative, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { build, version } from 'esbuild'
import { migration_script_names, sha256 } from './catalog'
import { package_native_runtime, sharp_tag } from './native'

const project_root = resolve(import.meta.dirname, '../..')
// Only the frozen STML builds still import the retired Markdown renderer.
const frozen_markdown = new Set(['markdown', 'markdown-source', 'markdown-syntax', 'html', 'carousel', 'private', 'private-lexer']
  .map(name => `server/shared/content-${name}.ts`))
const frozen_content_card = new Set(['core', 'urls', 'references', 'id-references', 'front-matter', 'card-spacing', 'tag-layout'].map(name => `packages/stml/src/${name}.ts`))
const before_content_card = new Set(['card-spacing', 'tag-layout', 'format-layout', 'urls', 'native-anchor'].map(name => `packages/stml/src/${name}.ts`))
const frozen_description = new Set(['packages/stml/src/core.ts', 'packages/stml/src/front-matter.ts', 'packages/stml/src/lint-codes.ts'])
const frozen_id = new Set([
  'packages/stml/src/reference-occurrences.ts',
  'scripts/content/id-reference-cutover.ts',
  'server/shared/api-error.ts',
  'server/shared/settings.generated.ts',
  'packages/stml/src/front-matter.ts',
  'packages/stml/src/core.ts',
  'server/shared/content-html-view.ts',
  'server/shared/content-story-html.ts',
  'server/shared/policies.ts',
  'server/shared/content-workspace.ts',
  'server/services/content/id-reference.repository.ts',
])
const frozen_stml = new Set([
  'packages/stml/src/front-matter.ts',
  'packages/stml/src/core.ts',
  'packages/stml/src/urls.ts',
  'server/shared/content-html-view.ts',
  'server/shared/content-story-html.ts',
  'server/shared/policies.ts',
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

export function frozen_plugins(filename: string): Plugin[] {
  const card_cutover = filename === '20261221003000_content_card.ts'
  const description_cutover = filename === '20261217000000_story_description.ts'
  const id_cutover = filename === '20261214180000_stml_id_references.ts'
  // Compare the old publication against the parser and renderer used for its original backfill.
  const policy_snapshots = filename === '20261227000400_retire_policy_snapshots.ts'
  if (! card_cutover && ! description_cutover && ! id_cutover && ! policy_snapshots && filename > '20261214170000_policy_body_evidence.ts')
    return []

  function snapshot_folder(key: string) {
    if (frozen_markdown.has(key) || key === 'server/shared/content-reference.ts' || key === 'packages/stml/src/archive-layout.ts')
      return 'frozen-stml'
    // These three builds share the same renderer, independent of live page routes.
    if ((card_cutover || description_cutover) && key === 'server/shared/content-html-view.ts')
      return 'frozen-id'
    if (card_cutover)
      return frozen_content_card.has(key) ? 'frozen-content-card' : undefined
    if (before_content_card.has(key) && (description_cutover || id_cutover || ! frozen_stml.has(key)))
      return 'frozen-before-content-card'
    if (key === 'server/services/content/version.repository.ts' || key === 'packages/stml/src/references.ts' || key === 'packages/stml/src/id-references.ts'
      || (! description_cutover && key === 'packages/stml/src/lint-codes.ts')) {
      return 'frozen-stml'
    }
    if (description_cutover)
      return frozen_description.has(key) ? 'frozen-description' : undefined
    if (! (id_cutover ? frozen_id : frozen_stml).has(key))
      return
    return id_cutover && key !== 'packages/stml/src/front-matter.ts' ? 'frozen-id' : 'frozen-stml'
  }

  // Keep the original resolved paths so historic artifact bytes stay identical.
  return [{
    name: card_cutover ? 'frozen-content-card' : 'frozen-stml',
    setup(builder) {
      // Virtual paths bypass package.json's module type. Use .mts to preserve
      // the original ESM interop with the Markdown parser's CommonJS imports.
      builder.onResolve({ filter: /content-[\w-]+$/ }, ({ path, resolveDir }) => {
        const base = path.startsWith('@shared/') ? resolve(project_root, 'server/shared', path.slice('@shared/'.length)) : resolve(resolveDir, path)
        if (frozen_markdown.has(`${relative(project_root, base).replaceAll('\\', '/')}.ts`))
          return { path: `${base}.mts` }
      })
      builder.onLoad({ filter: /\.m?ts$/ }, async ({ path }) => {
        const key = relative(project_root, path).replaceAll('\\', '/').replace(/\.mts$/, '.ts')
        const folder = snapshot_folder(key)
        if (folder) {
          const contents = await readFile(resolve(import.meta.dirname, folder, `${key}.txt`), 'utf8')
          return { contents, loader: 'ts', resolveDir: dirname(path) }
        }
      })
    },
  }]
}

/** Reuse a migration's frozen dependencies in local checks without running the migration. */
export async function load_frozen_tool<T>(filename: string, entry: string): Promise<T> {
  const plugins = frozen_plugins(filename)
  if (! plugins.length)
    throw new Error(`没有冻结构建规则：${filename}`)
  const { outputFiles } = await build({ ... maintenance_build_options, plugins,
    entryPoints: [resolve(project_root, 'scripts', entry)], write: false })
  const bytes = Buffer.from(outputFiles[0]!.contents)
  const dir = resolve(project_root, '.nuxt/migration-tools')
  await mkdir(dir, { recursive: true })
  const outfile = resolve(dir, `${sha256(bytes)}.mjs`)
  await write_complete(outfile, bytes)
  return import(pathToFileURL(outfile).href)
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
      minifyWhitespace: true,
      minifySyntax: true,
      minifyIdentifiers: true,
      plugins: frozen_plugins(filename),
    })
    for (const item of Object.values(result.metafile!.outputs).flatMap(item => item.imports)) {
      if (item.external && ! item.path.startsWith('node:') && ! builtinModules.includes(item.path) && ! ['proxy-agent', 'sharp'].includes(item.path))
        throw new Error(`迁移脚本仍依赖未打包模块：${filename}`)
    }
    const needs_sharp = Object.values(result.metafile!.outputs).some(item => item.imports.some(imported => imported.path === 'sharp'))
    let bytes = Buffer.from(result.outputFiles[0]!.contents)
    if (needs_sharp)
      bytes = Buffer.concat([Buffer.from(`// migration-native-sharp:${await sharp_tag()}\n`), bytes])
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
