import { computed, ref } from 'vue'

export function create_app_update_prompt(loaded: string, read_version: (current: string) => Promise<string>, refresh_page: () => Promise<string | undefined>) {
  const latest = ref(loaded)
  const dismissed = ref('')
  const pending = ref(false)
  const error = ref('')
  const available = computed(() => latest.value !== loaded)
  const visible = computed(() => available.value && latest.value !== dismissed.value)
  let checking = false
  let refresh_attempts = 0

  function remember(id: string) {
    if (id !== latest.value) {
      latest.value = id
      error.value = ''
    }
  }
  async function check() {
    if (! loaded || checking || pending.value)
      return
    checking = true
    const attempt = refresh_attempts
    try {
      const id = await read_version(latest.value)
      if (attempt === refresh_attempts)
        remember(id)
    }
    catch {
      // Site restarts and offline tabs must never trigger a refresh prompt.
    }
    finally {
      checking = false
    }
  }
  function dismiss() {
    if (! pending.value)
      dismissed.value = latest.value
  }
  function reopen() {
    dismissed.value = ''
  }
  async function refresh() {
    if (! available.value || pending.value)
      return
    refresh_attempts ++
    pending.value = true
    error.value = ''
    try {
      remember(await read_version(loaded))
    }
    catch {
      error.value = '暂时无法确认新版本可用，请稍后重试'
    }
    try {
      if (! error.value && available.value) {
        const failure = await refresh_page()
        // reload() returns before the browser replaces the current document.
        if (failure === undefined)
          return
        error.value = failure
      }
    }
    catch {
      error.value = '刷新前的处理没有完成，请稍后重试'
    }
    pending.value = false
  }
  return { available, visible, pending, error, check, dismiss, reopen, refresh }
}
