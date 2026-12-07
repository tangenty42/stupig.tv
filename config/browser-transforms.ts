import { babel } from '@rollup/plugin-babel'

/** Preserve Unicode regex semantics after Vite strips types and before Oxc lowers literals to constructors. */
export function browser_regexp_plugin() {
  return {
    ... babel({
      babelHelpers: 'bundled',
      babelrc: false,
      configFile: false,
      extensions: ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts'],
      plugins: ['@babel/plugin-transform-unicode-sets-regex'],
    }),
    apply: 'build' as const,
    enforce: 'post' as const,
  }
}
