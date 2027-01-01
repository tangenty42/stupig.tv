import { execFileSync, execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { sdk_version } from '../../config/thirdsword.ts'

// Keep private credentials and package bytes outside pnpm's shared lockfile
// and the caches used by public PRs. Only npm reads the user's registry auth.
const digest = '36788e5f929207644bfe08264eb22ff17d80f622b622e4a43409e06e1de5427e'
const base = resolve('.cache/thirdsword')
const dest = join(base, sdk_version)
const supplied = process.argv[2]
const name = '@tangenty42/thirdsword'
mkdirSync(base, { recursive: true })
const work = mkdtempSync(join(base, 'stage-'))
try {
  const archive = supplied ? resolve(supplied) : join(work, `tangenty42-thirdsword-${sdk_version}.tgz`)
  if (! supplied) {
    execSync(`npm pack ${name}@${sdk_version} --ignore-scripts --registry=https://npm.pkg.github.com`, {
      cwd: work, stdio: 'inherit', windowsHide: true,
    })
  }
  if (createHash('sha256').update(readFileSync(archive)).digest('hex') !== digest)
    throw new Error('Unexpected thirdsword archive checksum')
  const stage = join(work, 'verified')
  mkdirSync(stage)
  execFileSync('tar', ['-xzf', archive, '-C', stage], { windowsHide: true })
  const manifest = JSON.parse(readFileSync(join(stage, 'package/package.json'), 'utf8'))
  if (manifest.name !== name || manifest.version !== sdk_version)
    throw new Error('Unexpected thirdsword package')
  if (existsSync(dest)) {
    for (const path of ['package.json', ... manifest.files]) {
      if (! readFileSync(join(stage, 'package', path)).equals(readFileSync(join(dest, 'package', path))))
        throw new Error(`Local SDK differs from the private package: ${path}`)
    }
  }
  else {
    renameSync(stage, dest)
  }
  process.stdout.write(`Verified ${name}@${sdk_version}. Restart Nuxt to use it.\n`)
}
finally {
  rmSync(work, { recursive: true, force: true })
}
