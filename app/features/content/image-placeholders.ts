const loaded_iframes = new WeakSet<HTMLIFrameElement>()
const loaded_image_requests = new WeakMap<HTMLImageElement, string>()

function image_request_key(image: HTMLImageElement) {
  return JSON.stringify([image.getAttribute('src'), image.getAttribute('srcset'), image.src, image.currentSrc])
}

function css_time_ms(value: string) {
  const time = value.trim()
  return Number.parseFloat(time) * (time.endsWith('ms') ? 1 : 1000)
}

export type ImageLoadState = 'loading' | 'loaded' | 'error'

/** `complete` is also true for an empty img; only classify an actual request. */
export function image_load_state(image: HTMLImageElement): ImageLoadState {
  const source = image.getAttribute('src')?.trim()
  const sources = image.getAttribute('srcset')?.trim()
  const selected = image.currentSrc
  if (! source && ! sources && ! selected)
    return 'loading'
  if (! image.complete)
    return 'loading'
  // Reassigning src may temporarily leave the previous request's cached image.
  // Responsive candidates legitimately differ from the fallback src.
  if (source && ! sources && selected && image.src && selected !== image.src)
    return 'loading'
  return image.naturalWidth > 0 ? 'loaded' : 'error'
}

function set_image_state(frame: HTMLElement, state: ImageLoadState) {
  delete frame.dataset.imageLoaded
  delete frame.dataset.imageError
  if (state === 'loading') {
    delete frame.dataset.imageSlow
    frame.setAttribute('aria-busy', 'true')
  }
  else {
    frame.dataset[state === 'loaded' ? 'imageLoaded' : 'imageError'] = ''
    frame.removeAttribute('aria-busy')
  }
}

/** A representation switch must not reuse the previous image's settled state. */
export function reset_image_placeholder(image: HTMLImageElement) {
  const frame = image.parentElement
  if (! frame)
    return
  loaded_image_requests.delete(image)
  set_image_state(frame, 'loading')
}

export function delay_image_placeholder(frame: HTMLElement, image?: HTMLImageElement) {
  delete frame.dataset.imageSlow
  const timer = setTimeout(() => {
    // Never put a placeholder back over pixels already painted before load/decode.
    if (! image?.complete)
      frame.dataset.imageSlow = ''
  }, image ? 500 : 150)
  return () => clearTimeout(timer)
}

// Only processed attachments have a second display format. Keep the same
// version, policy scope and fragment, and never substitute an explicit role.
function use_image_fallback(image: HTMLImageElement) {
  const src = image.getAttribute('src')
  if (! src || image.srcset || ! /^\/api\/links\/attachments\/[1-9]\d*\?/.test(src))
    return false
  const url = new URL(image.src)
  if (! url.searchParams.get('version') || url.searchParams.has('role'))
    return false
  url.searchParams.set('role', 'fallback')
  image.setAttribute('src', url.pathname + url.search + url.hash)
  return true
}

/** DOM-owned loading state, including raw formats without an LQIP. */
export function observe_image_placeholders(root: HTMLElement) {
  const cleanups: (() => void)[] = []
  const images = root.querySelectorAll<HTMLImageElement>('.img-frame > img')
  images.forEach((image) => {
    const frame = image.parentElement!
    let active = true
    let resize: Animation | undefined
    let cancel_delay: (() => void) | undefined
    let decoding: { request: string } | undefined
    const update = (state: ImageLoadState) => {
      if (! active || image.parentElement !== frame)
        return
      if (state === 'error' && frame.dataset.imageSized !== undefined && use_image_fallback(image)) {
        // Keep the current placeholder and its original delay through the switch.
        cancel_delay ??= delay_image_placeholder(frame, image)
        return
      }
      cancel_delay?.()
      if (state === 'loading')
        cancel_delay = delay_image_placeholder(frame, image)
      // Extend the visual crossfade to the frame when its intrinsic size was unknown.
      const from = (state !== 'loaded' || frame.dataset.imageSlow !== undefined) && typeof frame.animate === 'function' ? frame.getBoundingClientRect() : null
      resize?.cancel()
      resize = undefined
      set_image_state(frame, state)
      if (state === 'loaded')
        loaded_image_requests.set(image, image_request_key(image))
      else
        loaded_image_requests.delete(image)
      if (! from?.width || ! from.height)
        return
      const style = getComputedStyle(frame)
      const duration = css_time_ms(style.getPropertyValue('--image-state-duration'))
      if (! (duration > 0))
        return
      const to = frame.getBoundingClientRect()
      const sizes = (box: DOMRect) => ({ width: `${box.width}px`, height: `${box.height}px` })
      if (from.width !== to.width || from.height !== to.height)
        resize = frame.animate([sizes(from), sizes(to)], { duration, easing: style.getPropertyValue('--image-state-easing').trim() || 'ease' })
    }
    const initial_state = image_load_state(image)
    const already_loaded = frame.dataset.imageLoaded !== undefined && initial_state === 'loaded' && loaded_image_requests.get(image) === image_request_key(image)
    if (! already_loaded)
      reset_image_placeholder(image)
    const loaded = () => {
      const state = image_load_state(image)
      if (state !== 'loaded') {
        decoding = undefined
        update(state)
        return
      }
      const request = image_request_key(image)
      if (decoding?.request === request || loaded_image_requests.get(image) === request)
        return
      decoding = undefined
      if (frame.dataset.imageLoaded !== undefined && loaded_image_requests.get(image) !== request)
        reset_image_placeholder(image)
      const layer = frame.querySelector<HTMLElement>(':scope > .image-lqip')
      if (! layer || typeof image.decode !== 'function') {
        update('loaded')
        return
      }
      // The load event can arrive before the image has pixels ready to paint.
      const pending = { request }
      decoding = pending
      const finish_decode = () => {
        if (! active || decoding !== pending || image.parentElement !== frame)
          return
        decoding = undefined
        if (image_request_key(image) !== request)
          return
        const state = image_load_state(image)
        if (state === 'loaded')
          update('loaded')
        else if (state === 'error')
          update('error')
      }
      // Decode can reject on a source change. Use the live request and native
      // state to decide whether to display an error.
      void image.decode().then(finish_decode, finish_decode)
    }
    // A queued error may belong to a source already replaced during hydration.
    const failed = () => {
      if (image_load_state(image) === 'error') {
        decoding = undefined
        update('error')
      }
    }
    image.addEventListener('load', loaded)
    image.addEventListener('error', failed)
    if (! already_loaded) {
      if (initial_state === 'loading')
        cancel_delay = delay_image_placeholder(frame, image)
      else
        update(initial_state)
    }
    cleanups.push(() => {
      active = false
      cancel_delay?.()
      resize?.cancel()
      image.removeEventListener('load', loaded)
      image.removeEventListener('error', failed)
    })
  })
  const iframe_frames = root.matches('.img-frame.iframe-frame') ? [root] : root.querySelectorAll<HTMLElement>('.img-frame.iframe-frame')
  iframe_frames.forEach((frame) => {
    const iframe = frame.querySelector<HTMLIFrameElement>(':scope > iframe')
    if (! iframe) {
      frame.dataset.imageError = ''
      frame.removeAttribute('aria-busy')
      return
    }
    const loaded = () => {
      loaded_iframes.add(iframe)
      frame.dataset.imageLoaded = ''
      delete frame.dataset.imageError
      frame.removeAttribute('aria-busy')
    }
    delete frame.dataset.imageLoaded
    delete frame.dataset.imageError
    frame.setAttribute('aria-busy', 'true')
    iframe.addEventListener('load', loaded)
    if (loaded_iframes.has(iframe)) {
      loaded()
    }
    else {
      // A cross-origin player may finish before hydration attaches the load
      // listener. Once its document is inaccessible, navigation has committed.
      try {
        if (iframe.contentWindow && ! iframe.contentDocument)
          loaded()
      }
      catch {
        loaded()
      }
    }
    cleanups.push(() => iframe.removeEventListener('load', loaded))
  })
  return () => cleanups.forEach(cleanup => cleanup())
}
