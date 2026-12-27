import type { CaptchaAction, CaptchaInput } from '@shared/types/captcha'

interface Turnstile {
  render: (container: HTMLElement, options: {
    'sitekey': string
    'action': CaptchaAction
    'size': 'flexible'
    'retry': 'never'
    'response-field': false
    'callback': (token: string) => void
    'error-callback': () => boolean
    'expired-callback': () => void
    'timeout-callback': () => void
    'unsupported-callback': () => void
  }) => string
  remove: (id: string) => void
}

declare global {
  interface Window {
    turnstile?: Turnstile
  }
}

let loading: Promise<Turnstile> | undefined

function load_turnstile() {
  if (window.turnstile)
    return Promise.resolve(window.turnstile)
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
    script.async = true
    const timeout = setTimeout(fail, 15000)
    function fail() {
      clearTimeout(timeout)
      script.remove()
      reject(new Error('人机验证加载失败，请检查网络后重试'))
    }
    script.onerror = fail
    script.onload = () => {
      clearTimeout(timeout)
      if (window.turnstile)
        resolve(window.turnstile)
      else
        fail()
    }
    document.head.append(script)
  }).finally(() => { loading = undefined })
  return loading
}

// Only client-side calls create a request. Late callbacks cannot settle a newer one.
type WidgetCleanup = (remove: () => void) => void
let pending: { mount: (el: HTMLElement, cleanup?: WidgetCleanup) => void, cancel: () => void } | undefined

export function useCaptcha() {
  const config = useRuntimeConfig().public
  const showing = useState('captcha_showing', () => false)

  async function verify(action: CaptchaAction) {
    if (import.meta.server)
      throw new Error('verify() cannot run on the server')
    if (config.app.captcha.debug)
      return
    if (pending)
      throw new Error('不兑！我成替身了？')

    return new Promise<CaptchaInput>((resolve, reject) => {
      let mounted = false
      let remove: (() => void) | undefined
      const cancel = () => finish(new Error('用户打断了施法'))
      const expired = () => finish(new Error('人机验证已超时，请重试'))
      const failed = () => finish(new Error('不兑，验证码有问题'))
      const timer = setTimeout(expired, 120000)
      function finish(result: Error | CaptchaInput) {
        if (pending?.cancel !== cancel)
          return
        pending = undefined
        clearTimeout(timer)
        window.removeEventListener('pagehide', cancel)
        showing.value = false
        if (result instanceof Error)
          reject(result)
        else
          resolve(result)
        remove?.()
      }
      async function mount(el: HTMLElement, cleanup?: WidgetCleanup) {
        if (mounted)
          return
        mounted = true
        try {
          const sdk = await load_turnstile()
          if (pending?.cancel !== cancel)
            return
          const id = sdk.render(el, {
            'sitekey': config.turnstile.siteKey,
            action,
            'size': 'flexible',
            'retry': 'never',
            'response-field': false,
            'callback': token => token ? finish({ turnstile_token: token }) : finish(new Error('验牌失败！')),
            'error-callback': () => {
              failed()
              return true
            },
            'expired-callback': expired,
            'timeout-callback': expired,
            'unsupported-callback': failed,
          })
          const dispose = () => sdk.remove(id)
          if (pending?.cancel !== cancel)
            dispose()
          else
            remove = cleanup ? () => cleanup(dispose) : dispose
        }
        catch {
          finish(new Error('人机验证加载失败，请检查网络后重试'))
        }
      }
      pending = { mount, cancel }
      window.addEventListener('pagehide', cancel)
      showing.value = true
    })
  }

  function mount_widget(el: unknown, cleanup?: WidgetCleanup) {
    if (el instanceof HTMLElement)
      pending?.mount(el, cleanup)
  }

  return { verify, showing, mount_widget, cancel: () => pending?.cancel() }
}
