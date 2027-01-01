import { describe, expect, it } from 'vitest'
import { attachment_can_read, attachment_is_media, attachment_is_restricted } from './rules'

function attachment(mime_type: string | null) {
  return { mime_type }
}

it('keeps private access independent of the public redaction', () => {
  const redaction = { is_private: false, url: '/api/links/attachments/12?version=v1' }
  const source = { is_private: true, url: null, redacted_url: redaction.url }
  expect(attachment_is_restricted(source)).toBe(true)
  expect(attachment_can_read(source)).toBe(false)
  expect(attachment_can_read({ ... source, url: '/api/links/attachments/11?version=v1' })).toBe(true)
  expect(attachment_is_restricted(redaction)).toBe(false)
  expect(attachment_can_read(redaction)).toBe(true)
})

describe('attachment_is_media', () => {
  // The exemption is what keeps a video/audio row opening inline instead of
  // being forced into a download, so the prefix list has to cover all three
  // media families rather than images alone.
  it('treats image, video and audio as viewable media', () => {
    expect(attachment_is_media(attachment('image/png'))).toBe(true)
    expect(attachment_is_media(attachment('image/svg+xml'))).toBe(true)
    expect(attachment_is_media(attachment('video/mp4'))).toBe(true)
    expect(attachment_is_media(attachment('audio/mpeg'))).toBe(true)
  })

  it('leaves documents and unknown types as downloads', () => {
    expect(attachment_is_media(attachment('application/pdf'))).toBe(false)
    expect(attachment_is_media(attachment('text/markdown'))).toBe(false)
    expect(attachment_is_media(attachment('application/octet-stream'))).toBe(false)
    expect(attachment_is_media(attachment(null))).toBe(false)
  })

  // A mime type with no subtype separator must not read as media; matching is
  // anchored so `imagex/foo` cannot slip through.
  it('anchors the type prefix', () => {
    expect(attachment_is_media(attachment('imagex/png'))).toBe(false)
    expect(attachment_is_media(attachment('notimage/png'))).toBe(false)
  })
})
