function breadcrumb_state() {
  return useState<{ path: string, title: string } | null>('breadcrumb-title', () => null)
}

/** Pages supply the published title from their own query, never the draft title. */
export function useBreadcrumbTitle(source: () => string | null | undefined) {
  const route = useRoute()
  const state = breadcrumb_state()
  watch(() => [route.path, source()] as const, ([path, title]) => {
    state.value = { path, title: title?.trim() || '—' }
  }, { immediate: true, flush: 'sync' })
}

export function useBreadcrumbLabel() {
  const route = useRoute()
  const state = breadcrumb_state()
  return computed(() => state.value?.path === route.path ? state.value.title : '—')
}
