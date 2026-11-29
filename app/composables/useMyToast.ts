import type { VNodeChild } from 'vue'
import { useToast } from 'primevue/usetoast'

const TOAST_LIFE = 3000

type ToastDetail = string | (() => VNodeChild)

export function useMyToast() {
  const toast = useToast()
  const muted = useState('toast-muted', () => false)

  function show(detail: ToastDetail, severity: 'warn' | 'success' | 'info', summary: string) {
    if (muted.value) {
      return
    }

    onNuxtReady(() => toast.add({
      detail,
      life: TOAST_LIFE,
      severity,
      summary,
    }))
  }

  function error(title_or_error: unknown) {
    warn(error_message(title_or_error))
  }

  function warn(detail: ToastDetail) {
    if (detail)
      show(detail, 'warn', '出错了')
  }

  function ok(detail: ToastDetail) {
    show(detail, 'success', '搞定')
  }

  function info(detail: ToastDetail) {
    show(detail, 'info', '提示')
  }

  function dead() {
    muted.value = true
  }

  function clear() {
    toast.removeAllGroups()
  }

  return {
    error,
    warn,
    ok,
    info,
    dead,
    clear,
  }
}
