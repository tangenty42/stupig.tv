import sanitizeHtml from 'sanitize-html'
import { archiveIframeProviders, archiveIframeUrl, authoredArchiveUrl, nativeWebUrl } from '../../../../../prototypes/story-html/src/urls'

const iframe_hostnames = archiveIframeProviders.map(provider => new URL(provider.srcPrefix).hostname)

export function sanitize_story_html(html: string) {
  return sanitizeHtml(html, {
    allowedTags: [... sanitizeHtml.defaults.allowedTags, 'center', 'img', 'button', 'details', 'summary', 'video', 'audio', 'source', 'iframe'],
    allowedAttributes: {
      '*': ['class', 'id', 'title', 'lang', 'dir', 'role', 'tabindex', 'aria-*', 'data-*', 'style', 'align'],
      'a': ['href', 'name', 'target', 'rel', 'download', 'hreflang', 'type', 'referrerpolicy'],
      'img': ['src', 'srcset', 'sizes', 'alt', 'width', 'height', 'loading', 'decoding', 'referrerpolicy'],
      'button': [{ name: 'type', values: ['button'] }, 'disabled'],
      'ol': ['start', 'reversed'],
      'li': ['value'],
      'td': ['colspan', 'rowspan'],
      'th': ['colspan', 'rowspan', 'scope'],
      'col': ['span'],
      'colgroup': ['span'],
      'details': ['open'],
      'video': ['src', 'poster', 'controls', 'muted', 'loop', 'autoplay', 'preload', 'width', 'height'],
      'audio': ['src', 'controls', 'muted', 'loop', 'autoplay', 'preload'],
      'source': ['src', 'type'],
      'iframe': ['src', 'title', 'loading', 'allowfullscreen'],
    },
    allowedIframeHostnames: iframe_hostnames,
    exclusiveFilter: frame => frame.tag === 'iframe' && ! archiveIframeUrl(frame.attribs.src ?? ''),
    transformTags: {
      a: (tagName, attribs) => {
        // The renderer has already resolved usable att:// and content:// references.
        const card = /(?:^|\s)(?:link-card|link-group-target)(?:\s|$)/.test(attribs.class ?? '')
        const href = attribs.href
        const destination = card && href?.startsWith('/') ? href : authoredArchiveUrl(href, 'a')
        if (href !== undefined && ! nativeWebUrl(destination, 'link')) {
          delete attribs.href
          if (card) {
            delete attribs.target
            delete attribs.rel
            delete attribs.download
            attribs['data-invalid-link'] = ''
            attribs.role = 'link'
            attribs.tabindex = '0'
          }
        }
        return { tagName, attribs }
      },
    },
    allowedSchemes: ['https'],
    allowProtocolRelative: false,
    nonBooleanAttributes: [],
    allowedStyles: {
      '*': {
        'text-align': [/^(?:left|right|center|justify)$/],
        'width': [/^\d+(?:\.\d+)?(?:px|em|rem|%)$/],
        'height': [/^\d+(?:\.\d+)?(?:px|em|rem|%)$/],
        'max-width': [/^\d+(?:\.\d+)?(?:px|em|rem|%)$/],
        '--content-lqip': [/^url\(data:image\/(?:jpeg|png);base64,[a-z\d+/=]+\)$/i],
        '--content-image-width': [/^\d+px$/],
        '--content-image-ratio': [/^\d+(?:\.\d+)?(?:e-\d+)?$/i],
      },
    },
  })
}
