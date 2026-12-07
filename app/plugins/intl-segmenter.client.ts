// Chromium 80 / Firefox 78 have no native Intl.Segmenter. STML prose spacing
// segments graphemes, so inject the polyfill before any parse runs.
import '@formatjs/intl-segmenter/polyfill.js'

export default defineNuxtPlugin(() => {})
