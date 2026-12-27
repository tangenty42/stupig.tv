import { expect, it, vi } from 'vitest'

it('keeps Unicode spacing diagnostics when the browser needs the Segmenter polyfill', async () => {
  const native_intl = Intl
  const native_segmenter = Intl.Segmenter
  const legacy_intl = Object.defineProperties({}, {
    ... Object.getOwnPropertyDescriptors(Intl),
    Segmenter: { value: undefined, configurable: true, writable: true },
  })
  vi.stubGlobal('Intl', legacy_intl)
  vi.stubGlobal('defineNuxtPlugin', (setup: () => void) => setup)
  try {
    await import('../../../../plugins/intl-segmenter.client')
    const { parseArchiveForEditor } = await import('@stupig/stml/editor-archive')
    expect(typeof Intl.Segmenter).toBe('function')
    expect([... new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment('中e\u0301👨‍👩‍👧‍👦')].map(item => item.segment))
      .toEqual(['中', 'e\u0301', '👨‍👩‍👧‍👦'])
    const source = '---\ntitle: 档案\n---\n\n<p>👨‍👩‍👧‍👦 <strong>词</strong></p>\n'
    const diagnostics = parseArchiveForEditor(source).diagnostics
    expect(diagnostics.map(({ code, from, to }) => [code, source.slice(from, to)])).toEqual([['W28', ' ']])
    expect(native_intl.Segmenter).toBe(native_segmenter)
  }
  finally {
    vi.unstubAllGlobals()
  }
})
