import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

async function buildDemo() {
  const root = import.meta.dirname
  const outdir = resolve(root, 'dist')
  const { outputFiles } = await build({
    absWorkingDir: root,
    entryPoints: ['src/demo.tsx'],
    outdir,
    bundle: true,
    write: false,
    format: 'iife',
    target: ['es2024'],
    jsxFactory: 'h',
    jsxFragment: 'Fragment',
    define: {
      'process.env.NODE_ENV': '"production"',
      '__VUE_OPTIONS_API__': 'true',
      '__VUE_PROD_DEVTOOLS__': 'false',
      '__VUE_PROD_HYDRATION_MISMATCH_DETAILS__': 'false',
    },
    loader: { '.png': 'dataurl', '.jpg': 'dataurl', '.webp': 'dataurl', '.svg': 'dataurl' },
    minify: true,
  })

  const script = outputFiles.find(file => file.path.endsWith('.js'))
  if (! script)
    throw new Error('Expected the standalone demo to produce JavaScript')
  const css = outputFiles.find(file => file.path.endsWith('.css'))?.text ?? ''
  const html = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>档案 Markdown 原型</title>
    <style>${css.replace(/<\/style/gi, '<\\/style')}</style>
  </head>
  <body>
    <div id="app"></div>
    <script>${script.text.replace(/<\/script/gi, '<\\/script')}</script>
  </body>
</html>
`

  await mkdir(outdir, { recursive: true })
  const destination = resolve(outdir, 'index.html')
  await writeFile(destination, html)
  process.stdout.write(`${destination}\n`)
}

buildDemo().catch((error) => {
  process.stderr.write(`${error}\n`)
  process.exitCode = 1
})
