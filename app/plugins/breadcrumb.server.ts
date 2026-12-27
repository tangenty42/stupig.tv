import { escapeHtml } from 'markdown-it/lib/common/utils.mjs'

export default defineNuxtPlugin((app) => {
  const label = useBreadcrumbLabel()
  // The header precedes NuxtPage in the SSR stream. Fill only its marked text
  // node once page setup has resolved. Hydration reads the same Nuxt state.
  app.hook('app:rendered', ({ renderResult }) => {
    if (renderResult && label.value !== '—') {
      renderResult.html = renderResult.html.replace(/(<span\b[^>]* data-page-title="true"[^>]*>)—<\/span>/, (_, start) => `${start}${escapeHtml(label.value)}</span>`)
    }
  })
})
