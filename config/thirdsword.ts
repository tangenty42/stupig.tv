import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

export const sdk_version = '0.4.0'

// Unprivileged checkouts and pull requests must build without private code.
// Keep subpaths distinct so a web import never traverses the Node entry.
export function thirdsword_aliases(root: string) {
  const dist = resolve(root, '.cache/thirdsword', sdk_version, 'package/dist')
  const fallback = resolve(root, 'config/thirdsword-disabled.ts')
  const installed = ['web', 'server'].every(name => existsSync(resolve(dist, `${name}.js`)))
  return {
    '@tangenty42/thirdsword/web': installed ? resolve(dist, 'web.js') : fallback,
    '@tangenty42/thirdsword/server': installed ? resolve(dist, 'server.js') : fallback,
  }
}
