/** Saved dialect identifiers are protocol constants, independent of deployment settings. */
const attachment_ref_scheme = 'att://'
const story_ref_scheme = 'story://'

type ContentRef
  = | { kind: 'attachment', path: string }
    | { kind: 'story', title: string }

// eslint-disable-next-line no-control-regex -- names exclude control characters
export const link_file_name_illegal_chars = /[<>:"?*|()[\]\\/\s#@&=%`\x00-\x1F\x7F]/g

function decode_content_destination(destination: string) {
  try {
    return decodeURIComponent(destination)
  }
  catch {
    return destination
  }
}

function valid_segment(segment: string) {
  link_file_name_illegal_chars.lastIndex = 0
  return Boolean(segment) && ! link_file_name_illegal_chars.test(segment)
}

/** Parse the original string: URL() would incorrectly treat the first path segment as a host. */
export function parse_content_ref(destination: string): ContentRef | null {
  const decoded = decode_content_destination(destination.split(/[?#]/, 1)[0]!)
  if (decoded.toLowerCase().startsWith(attachment_ref_scheme)) {
    const path = decoded.slice(attachment_ref_scheme.length).replace(/\/$/, '')
    return path.split('/').every(valid_segment) ? { kind: 'attachment', path } : null
  }
  if (decoded.toLowerCase().startsWith(story_ref_scheme)) {
    const title = decoded.slice(story_ref_scheme.length)
    return valid_segment(title) ? { kind: 'story', title } : null
  }
  return null
}

export function content_name_key(name: string) {
  return name.normalize('NFC').toLowerCase()
}

/** Scope is supplied separately: attachment names are local, story titles global. */
export function content_reference_key(destination: string) {
  const ref = parse_content_ref(destination)
  if (! ref)
    return null
  return 'path' in ref ? format_attachment_ref(content_name_key(ref.path)) : format_story_ref(content_name_key(ref.title))
}

export function format_attachment_ref(path: string) {
  return attachment_ref_scheme + path.replace(/\/$/, '')
}

export function format_story_ref(title: string) {
  return story_ref_scheme + title
}
