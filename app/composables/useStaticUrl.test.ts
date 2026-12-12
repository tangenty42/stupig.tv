import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useStaticUrl } from './useStaticUrl'

beforeEach(() => {
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { oss: { buckets: { public: { publicBaseUrl: 'https://assets.test/files/' } } } } }))
})
afterEach(() => vi.unstubAllGlobals())

describe('asset addresses', () => {
  it('uses the configured OSS origin for distributed assets and avatars', () => {
    const url = useStaticUrl()
    expect(url('oss://assets/badges/image.webp')).toBe('https://assets.test/files/assets/badges/image.webp')
    expect(url('oss://avatar/1.jpg?version=v1')).toBe('https://assets.test/files/avatar/1.jpg?version=v1')
    expect(url('/assets/image.webp')).toBe('https://assets.test/files/assets/image.webp')
    expect(url('https://example.test/a.svg?version=v1')).toBe('https://example.test/a.svg?version=v1')
    expect(url(null)).toBe('')
    expect(url('')).toBe('')
  })

  it('keeps app assets on the current site', () => {
    const url = useStaticUrl()
    expect(url('public://imgs/stupig-icon.svg')).toBe('/imgs/stupig-icon.svg')
    expect(url('public://content/12?tab=attachments#file')).toBe('/content/12?tab=attachments#file')
    expect(url('/imgs/stupig-icon.svg')).toBe('/imgs/stupig-icon.svg')
  })

  it('keeps attachment reads on the authenticated same-origin route', () => {
    const url = useStaticUrl()
    expect(url('/api/links/attachments/12?version=v2')).toBe('/api/links/attachments/12?version=v2')
    expect(url('oss://content/12?version=v2&role=display')).toBe('/api/links/attachments/12?version=v2&role=display')
    expect(url('oss://content/12')).toBe('')
    expect(url('oss://content/att/image.png?version=v1')).toBe('')
    expect(url('content/att/image.png?version=v1')).toBe('')
  })

  it('rejects retired prefixes and paths that escape their intended namespace', () => {
    const url = useStaticUrl()
    expect(url('oss://imgs/stupig-icon.svg')).toBe('')
    expect(url('oss://assets/%2e%2e/content/a')).toBe('')
    expect(url('public:////another.test/a')).toBe('')
    expect(url('//another.test/a')).toBe('')
  })
})
