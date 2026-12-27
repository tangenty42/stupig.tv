import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempDisposableSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

it('only stages fixes for matched paths and preserves the other hunks and files', () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), 'lint-staged-'))
  const cwd = fixture.path
  // Hooks can export GIT_INDEX_FILE and GIT_DIR. Never inherit the calling repository.
  const env = {
    ... Object.fromEntries(Object.entries(process.env).filter(([key]) => ! key.startsWith('GIT_'))),
    GIT_CONFIG_GLOBAL: join(cwd, 'no-global-config'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@localhost',
    GIT_COMMITTER_NAME: 'Fixture',
    GIT_COMMITTER_EMAIL: 'fixture@localhost',
  }
  const git = (... args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' })
  const write = (name: string, data: string) => writeFileSync(join(cwd, name), data)
  const read = (name: string) => readFileSync(join(cwd, name), 'utf8')
  const source = 'let a = 0\n// context\nlet b = 0\n'
  const staged = source.replace('a = 0', 'a = 1;')
  const fixed = staged.replace(';', '')

  git('init', '--template=', '-q')
  git('config', 'core.autocrlf', 'false')
  write('.lintstagedrc.json', JSON.stringify({ '*.js': 'node format.cjs' }))
  write('format.cjs', `const fs = require('node:fs')
for (const file of process.argv.slice(2))
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(';', ''))
// Simulate another program saving a tracked file while the formatter runs.
fs.appendFileSync('busy.js', '// saved during hook\\n')
`)
  for (const name of ['[id].js', 'i.js', 'busy.js', '部分 暂存.js', 'notes.md', 'deleted.md'])
    write(name, source)
  git('add', '.')
  git('commit', '-qm', 'seed')
  write('[id].js', staged)
  write('部分 暂存.js', staged)
  git('--literal-pathspecs', 'add', '--', '[id].js', '部分 暂存.js')

  write('部分 暂存.js', staged.replace('b = 0', 'b = 2'))
  write('i.js', 'untouched\n')
  write('busy.js', 'before\n')
  const notes = '未暂存的中文🐖\n'.repeat(24000)
  write('notes.md', notes)
  unlinkSync(join(cwd, 'deleted.md'))
  execFileSync(process.execPath, [fileURLToPath(import.meta.resolve('lint-staged/bin')), '--max-arg-length', '3000'], { cwd, env })

  expect(git('diff', '--cached', '--no-renames', '--name-only', '-z').split('\0').filter(Boolean).sort()).toEqual(['[id].js', '部分 暂存.js'])
  expect(git('show', ':[id].js')).toBe(fixed)
  expect(git('show', ':部分 暂存.js')).toBe(fixed)
  expect(read('部分 暂存.js')).toBe(fixed.replace('b = 0', 'b = 2'))
  expect(read('i.js')).toBe('untouched\n')
  expect(read('busy.js')).toBe('before\n// saved during hook\n')
  expect(read('notes.md') === notes).toBe(true)
  expect(existsSync(join(cwd, 'deleted.md'))).toBe(false)
  expect(git('stash', 'list')).toBe('')
}, 30_000)
