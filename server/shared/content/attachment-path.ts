import { archiveAttachmentForbiddenNameChars, archiveReservedAttachmentBase } from '@stupig/stml/references'
import { content_name_key } from '../content-reference'

export const attachment_name_illegal_chars = archiveAttachmentForbiddenNameChars

/** The folder path of an attachment path (`a/b/c.png` → `a/b`), or null for root files. */
export function attachment_folder_of(file_name: string) {
  const slash = file_name.lastIndexOf('/')
  return slash > 0 ? file_name.slice(0, slash) : null
}

// Extension → mime map for attachment display (icon/image detection); OSS
// listings carry no content type, so types are derived from the file name.
const attachment_mime_by_extension: Record<string, string> = {
  avif: 'image/avif',
  apng: 'image/apng',
  bmp: 'image/bmp',
  gif: 'image/gif',
  ico: 'image/x-icon',
  heic: 'image/heic',
  heif: 'image/heif',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  jxl: 'image/jxl',
  png: 'image/png',
  svg: 'image/svg+xml',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  webp: 'image/webp',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska',
  mov: 'video/quicktime',
  mp4: 'video/mp4',
  webm: 'video/webm',
  aac: 'audio/aac',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  csv: 'text/csv',
  md: 'text/markdown',
  txt: 'text/plain',
  json: 'application/json',
  pdf: 'application/pdf',
}

/** Best-effort mime type from the file extension; null when unknown. */
export function attachment_mime_type(file_name: string) {
  const dot = file_name.lastIndexOf('.')
  if (dot <= 0)
    return null
  return attachment_mime_by_extension[file_name.slice(dot + 1).toLowerCase()] ?? null
}

/** Accepted inputs; normalized display output is WebP with a JPEG fallback. */
export function processable_image_mime(mime: string | null | undefined) {
  return ['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/heic', 'image/heif'].includes(mime ?? '')
}

/** The file name without its folder prefix. */
export function attachment_base_name(file_name: string) {
  return file_name.slice(file_name.lastIndexOf('/') + 1)
}

/** The name with its extension lowercased (`A.PNG` → `A.png`); a name with no extension passes through. */
export function lowercased_attachment_extension(file_name: string) {
  const dot = file_name.lastIndexOf('.')
  // Dots in parent directories and a basename's leading dot are not extensions.
  return dot > file_name.lastIndexOf('/') + 1 ? `${file_name.slice(0, dot)}${file_name.slice(dot).toLowerCase()}` : file_name
}

// A `.good` path segment declares private access, inherited by its descendants.
// It is an ACL marker; uploaded bytes retain their original format.
export const private_attachment_suffix = '.good'

export function attachment_has_private_suffix(file_name: string) {
  return file_name.toLowerCase().endsWith(private_attachment_suffix)
}

/** Effective access includes declarations on any ancestor directory. */
export function attachment_path_is_private(path: string) {
  return path.split('/').some(attachment_has_private_suffix)
}

export function attachment_inherits_private(path: string) {
  return attachment_path_is_private(attachment_folder_of(path) ?? '')
}

/** The 删减版 of file `X.good` is file `X` in the same folder; none when `X` itself ends with `.good`. */
export function attachment_redaction_path(path: string) {
  const plain = attachment_name_without_private_suffix(path)
  return plain !== path && ! attachment_has_private_suffix(plain) ? plain : null
}

/** Privacy over a whole namespace: a 删减版 is public even inside a private folder. */
export function attachment_privacy(items: readonly { path: string, is_folder: boolean }[]) {
  const redactions = new Set(items.flatMap((item) => {
    const twin = item.is_folder ? null : attachment_redaction_path(item.path)
    return twin ? [content_name_key(twin)] : []
  }))
  return (path: string, is_folder: boolean) => (is_folder || ! redactions.has(content_name_key(path))) && attachment_path_is_private(path)
}

/** Strips one trailing private marker from the final path segment (`a.png.good` → `a.png`). */
export function attachment_name_without_private_suffix(file_name: string) {
  return attachment_has_private_suffix(file_name) ? file_name.slice(0, - private_attachment_suffix.length) : file_name
}

/**
 * The name an attachment is saved under: its base name, privacy marker
 * stripped, extension lowercased — legacy rows may still carry an uppercase
 * extension, while new uploads normalize extensions at admission.
 */
export function attachment_download_name(file_name: string) {
  return lowercased_attachment_extension(attachment_base_name(attachment_name_without_private_suffix(file_name)))
}

/**
 * Lowercase a stored name's extension, keeping any `.good` marker in place.
 *
 * The marker is itself the last dot, so lowercasing the final suffix alone
 * would leave the real extension (`secret.PNG.good` → `secret.PNG.good`) — the
 * file extension has to be normalized first and the marker re-appended.
 * Upload admission uses this rule; renames preserve the existing locked tail.
 * `lowercased_attachment_extension` is the primitive underneath it.
 */
export function normalized_attachment_extension(file_name: string) {
  if (! attachment_has_private_suffix(file_name))
    return lowercased_attachment_extension(file_name)
  return `${lowercased_attachment_extension(attachment_name_without_private_suffix(file_name))}${private_attachment_suffix}`
}

/**
 * A stored file name split into the part a rename edits and the part it locks,
 * for `folder/name.png.good` → `{ editable: 'name', locked: '.png.good' }`.
 *
 * The locked tail is the extension plus the privacy marker, so
 * `plain_file.good` locks only `.good` (there is no other extension). The
 * extension is locked because it decides the mime type and how the file
 * renders: letting it ride inside the editable text would let a rename dress a
 * file up as another kind. File renames keep the ACL marker locked; the
 * dedicated privacy action changes a file's own declaration.
 *
 * Shared so the rename prompt and the server's validation cannot disagree about
 * where the editable part ends.
 */
export function split_attachment_editable_name(file_name: string) {
  const base = attachment_base_name(file_name)
  const plain = attachment_name_without_private_suffix(base)
  const dot = plain.lastIndexOf('.')
  const editable = dot > 0 ? plain.slice(0, dot) : plain
  return {
    editable,
    locked: base.slice(editable.length),
  }
}

/** Join a folder and a base file name into an attachment path (null folder = root). */
export function attachment_path_join(folder: string | null, base_name: string) {
  return folder ? `${folder}/${base_name}` : base_name
}

/**
 * Display order for attachment and folder paths, shared so the server and the
 * client cannot disagree.
 *
 * `numeric` is what puts `2.png` before `10.png`: a plain string comparison
 * settles on the first character, where '1' < '2', before the '0' is ever
 * considered — so numbered files would read 1, 10, 11, 2, 3. The locale keeps
 * Chinese names in a sensible order rather than UTF-8 code-point order.
 *
 * The stem is compared before the extension. ICU ranks `_` below `.`, so a
 * whole-string compare puts `1_1.png` before `1.png` (the second character `_`
 * beats `.`), which reads backwards next to the auto-numbered siblings. Split
 * off the last extension first: `1` ties, then `_1` orders after the bare stem,
 * giving 1, 1_1, 1_2, 2, 2_1, 10 like a file manager.
 */
function split_sort_extension(name: string) {
  const base = name.slice(name.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  // dot 0 is a dotfile (`.env`), not an extension; -1 means none.
  if (dot <= 0)
    return [name, ''] as const
  const at = name.lastIndexOf('.')
  return [name.slice(0, at), name.slice(at)] as const
}

export function compare_attachment_names(left: string, right: string) {
  const options = { numeric: true } as const
  const [left_stem, left_ext] = split_sort_extension(left)
  const [right_stem, right_ext] = split_sort_extension(right)
  return left_stem.localeCompare(right_stem, 'zh-CN', options)
    || left_ext.localeCompare(right_ext, 'zh-CN', options)
    || left.localeCompare(right, 'zh-CN', options)
}

/** Directory views put folders first, then use the same natural name order. */
export function compare_attachment_items(left: { name: string, is_folder: boolean }, right: { name: string, is_folder: boolean }) {
  return Number(right.is_folder) - Number(left.is_folder) || compare_attachment_names(left.name, right.name)
}

/** The attachment fields the folder helpers read. */
export interface NamedAttachment {
  file_name: string
}

export interface ImageAttachment extends NamedAttachment {
  is_image: boolean
}

/** Destinations may be written with a trailing slash (`cards/`). */
function normalize_folder_path(folder_path: string) {
  return content_name_key(folder_path.replace(/\/+$/, '').trim())
}

/**
 * Whether a destination names a folder in this scope, including explicitly
 * stored empty directories. Files can also imply their ancestor directories.
 * An exact file match takes precedence.
 */
export function is_attachment_folder(attachments: readonly NamedAttachment[], folder_path: string, folders: readonly string[] = []) {
  const folder = normalize_folder_path(folder_path)
  if (! folder)
    return false
  if (attachments.some(item => content_name_key(item.file_name) === folder))
    return false
  const prefix = `${folder}/`
  return folders.some(path => content_name_key(path) === folder || content_name_key(path).startsWith(prefix)) || attachments.some(item => content_name_key(item.file_name).startsWith(prefix))
}

/** Count each direct file and subfolder, including folders implied by descendant paths. */
export function folder_item_count(attachments: readonly NamedAttachment[], folder_path: string, folders: readonly string[] = []) {
  const folder = normalize_folder_path(folder_path)
  if (! folder)
    return 0
  const prefix = `${folder}/`
  const children = new Set<string>()
  const add_child = (path: string) => {
    const key = content_name_key(path)
    if (! key.startsWith(prefix))
      return
    const [child] = key.slice(prefix.length).split('/', 1)
    if (child)
      children.add(child)
  }
  for (const attachment of attachments)
    add_child(attachment.file_name)
  for (const path of folders)
    add_child(path)
  return children.size
}

/**
 * The single message every duplicate-name refusal returns. The caller cannot
 * act on the difference between "the rename target is taken" and "the move
 * target is taken", and which of the two names is at fault is already visible
 * in the list, so the distinction only made the outcomes harder to predict.
 */
export const attachment_name_conflict_message = '操作时发生文件名冲突'

/** All ancestor folder paths of a path, deepest last (`a/b/c.png` → ['a', 'a/b']); empty at root. */
export function attachment_ancestor_folders(path: string) {
  const folders: string[] = []
  let folder = attachment_folder_of(path)
  while (folder) {
    folders.unshift(folder)
    folder = attachment_folder_of(folder)
  }
  return folders
}

/** Windows-reserved device basenames; matched against the stem before the first dot. */
const link_file_name_reserved_base = archiveReservedAttachmentBase

/**
 * Why one name segment (a file's base name, or a single folder level) may not
 * be used at all, or null when it is fine.
 *
 * The scope-independent half of name validation. The same rules have to hold
 * whether the name arrives as an upload, a rename, a replacement or a folder
 * operation, and the editor shows the author the identical text, so they live
 * here rather than in the tRPC schema or whichever service checks first.
 *
 * A `.good` suffix is accepted for both files and directories.
 */
export function attachment_name_segment_violation(name: string) {
  if (! name)
    return '文件名不能为空'
  if (name.startsWith('.') || name.endsWith('.'))
    return '文件名不能以点号开头或结尾'
  attachment_name_illegal_chars.lastIndex = 0
  if (name.startsWith(' ') || name.endsWith(' ') || attachment_name_illegal_chars.test(name))
    return '文件名包含不支持的字符'
  if (link_file_name_reserved_base.test(name.split('.')[0] ?? ''))
    return '文件名不能使用系统保留名'
  return null
}

/** The same for a `folder/name` path: every segment has to pass on its own. */
export function attachment_path_violation(path: string) {
  for (const segment of path.split('/')) {
    const violation = attachment_name_segment_violation(segment)
    if (violation)
      return violation
  }
  return null
}

export function link_file_name_byte_length(name: string) {
  return new TextEncoder().encode(name).length
}

/** Replace characters disallowed in archive attachment names and cap their bytes. */
function clean_attachment_segment(base: string, max_bytes: number): string {
  if (attachment_has_private_suffix(base))
    return clean_attachment_segment(attachment_name_without_private_suffix(base), max_bytes - private_attachment_suffix.length) + private_attachment_suffix
  let cleaned = base.replace(attachment_name_illegal_chars, '_').replace(/^[ .]+|[ .]+$/gu, '')
  if (link_file_name_reserved_base.test(cleaned.split('.')[0] ?? '')) {
    cleaned = `_${cleaned}`
  }
  let bytes = 0
  let truncated = ''
  for (const char of cleaned) {
    const size = link_file_name_byte_length(char)
    if (bytes + size > max_bytes) {
      break
    }
    bytes += size
    truncated += char
  }
  return truncated.replace(/[ .]+$/u, '') || 'file'
}

/** The last segment of a (possibly nested) upload path. */
function last_path_segment(raw: string) {
  return raw.replaceAll('\\', '/').split('/').pop() ?? ''
}

/**
 * Normalize one path segment; must match what the server stores. `max_bytes`
 * comes from env (common filesystems cap one name at 255 bytes).
 *
 * Deliberately leaves the case alone: a folder segment's dots are part of its
 * name, not an extension, so `My.Folder` keeps the case it was uploaded with.
 */
export function sanitize_attachment_segment(raw: string, max_bytes: number) {
  return clean_attachment_segment(last_path_segment(raw), max_bytes)
}

/**
 * Normalize an uploaded file name — one segment, plus its extension.
 *
 * The extension is lowercased here and only here: the mime map matches it
 * case-insensitively anyway, and normalizing keeps one stored name for the same
 * bytes. It runs before the byte cap because lowercasing can change a
 * character's byte length, and the cap has to hold for the stored name.
 */
export function sanitize_attachment_file_name(raw: string, max_bytes: number) {
  return clean_attachment_segment(normalized_attachment_extension(last_path_segment(raw)), max_bytes)
}

/** Normalize a (possibly nested) upload path (`folder/name.png`); only the last segment is a file name. */
export function sanitize_attachment_path(raw: string, max_bytes: number) {
  const parts = raw.replaceAll('\\', '/').split('/').filter(Boolean)
  const last = parts.length - 1
  return parts
    .map((part, index) => index === last
      ? sanitize_attachment_file_name(part, max_bytes)
      : sanitize_attachment_segment(part, max_bytes))
    .join('/') || 'file'
}

interface AttachmentRewriteStep {
  attachments?: { from: string, to: string, is_folder?: boolean }[]
}

/** Each step is simultaneous; subsequent steps replay in journal order. */
export function rewrite_attachment_path(path: string, step: AttachmentRewriteStep) {
  // Exact file mappings win; otherwise the most specific folder mapping wins.
  const key = content_name_key(path)
  const mapping = step.attachments?.find(item => ! item.is_folder && key === content_name_key(item.from))
    ?? step.attachments?.filter(item => item.is_folder && (key === content_name_key(item.from) || key.startsWith(`${content_name_key(item.from)}/`)))
      .sort((left, right) => right.from.length - left.from.length)[0]
  if (! mapping)
    return path
  const tail = mapping.is_folder ? path.split('/').slice(mapping.from.split('/').length).join('/') : ''
  return mapping.to + (tail ? `/${tail}` : '')
}
