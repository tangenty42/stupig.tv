import { draft_source_format, draft_upgrade_message } from '@shared/content-draft'
import { workspace_command_schema } from '@shared/content-workspace'
import { upload_batch_schema } from '@shared/content/attachments/upload'
import { settings } from '@shared/settings'
import { describe, expect, it } from 'vitest'
import { api_schema, draft_schema } from './schemas'

const request = { request_id: '00000000-0000-4000-8000-000000000001', scope_id: 1 }
const entry = { path: 'new photo.PNG', size: 10 }
describe('workspace request boundaries', () => {
  it('only accepts the selected attachment as an editor source and refuses obsolete download options', () => {
    const { image_editor_source, sign_attachment_download } = api_schema.content
    const image = { id: 1, version: 'a'.repeat(64) }
    const file = { story_id: 1, file_name: 'image.png', ... image }
    expect(image_editor_source.parse(image)).toEqual(image)
    expect(sign_attachment_download.parse(file)).toEqual({ ... file, role: 'display' })
    for (const invalid of [{ id: undefined }, { id: 0 }, { version: undefined }, { version: 'old' }])
      expect(sign_attachment_download.safeParse({ ... file, ... invalid }).success).toBe(false)
    for (const role of ['display', 'original'])
      expect(sign_attachment_download.parse({ ... file, role }).role).toBe(role)
    for (const extra of [{ redacted: true }, { redacted: false }, { other: 'unknown' }]) {
      expect(image_editor_source.safeParse({ ... image, ... extra }).success).toBe(false)
      expect(sign_attachment_download.safeParse({ ... file, ... extra }).success).toBe(false)
    }
    for (const role of ['redacted', 'redacted_display', 'redacted_fallback', 'auto', 'fallback', 'unknown'])
      expect(sign_attachment_download.safeParse({ ... file, role }).success).toBe(false)
  })
  it('preserves raw names and duplicate paths for transactional resolve', () => {
    const result = upload_batch_schema.parse({ ... request, entries: [entry, entry] })
    expect(result.entries.map(item => item.path)).toEqual(['new photo.PNG', 'new photo.PNG'])
    expect(Object.values(result.on_error).every(value => value === 'fail')).toBe(true)
  })
  it('admits a batch at the workspace limit and refuses an empty or oversized selection', () => {
    const limit = settings.app.content.attachment.workspace.batchLimit
    const entries = Array.from({ length: limit }, (_, index) => ({ path: `file-${index}.txt`, size: 10 }))
    expect(upload_batch_schema.safeParse({ ... request, entries }).success).toBe(true)
    expect(upload_batch_schema.safeParse({ ... request, entries: [... entries, { path: 'extra.txt', size: 10 }] }).success).toBe(false)
    expect(upload_batch_schema.safeParse({ ... request, entries: [] }).success).toBe(false)
  })
  it('requires a source version for replacement and rejects per-item resolution', () => {
    expect(upload_batch_schema.safeParse({ ... request, entries: [{ ... entry, purpose: 'replace' }] }).success).toBe(false)
    expect(upload_batch_schema.safeParse({ ... request, entries: [{ ... entry, on_error: 'skip' }] }).success).toBe(false)
    expect(upload_batch_schema.safeParse({ ... request, entries: [{ ... entry, purpose: 'replace', source: { id: 1, version: 'v1' } }] }).success).toBe(true)
  })
  it('addresses existing nodes by identity and retains invalid new names for resolve', () => {
    const result = workspace_command_schema.parse({ ... request, operation: 'rename', target: { id: 1, version: 'v1' }, name: 'new?name' })
    expect(result).toMatchObject({ name: 'new?name', target: { id: 1, version: 'v1' } })
    expect(workspace_command_schema.safeParse({ ... request, operation: 'delete', targets: [{ id: 1 }] }).success).toBe(false)
  })
  it('accepts delete without draft references and rejects the retired field', () => {
    const input = { ... request, operation: 'delete', targets: [{ id: 1, version: 'v1' }] }
    expect(workspace_command_schema.safeParse(input).success).toBe(true)
    expect(workspace_command_schema.safeParse({ ... input, draft_references: [] }).success).toBe(false)
  })
  it('does not expose legacy task or path mutation contracts', () => {
    for (const key of ['get_story', 'create_story', 'update_story', 'delete_story', 'create_task', 'preflight_task', 'rename_attachment', 'move_folder', 'delete_attachment', 'begin_upload_session'])
      expect(api_schema.content).not.toHaveProperty(key)
  })
})

describe('cloud draft command boundaries', () => {
  const lease = { page_id: 'a'.repeat(32), token: 'b'.repeat(64), epoch: 1 }
  const command = { id: 'c'.repeat(32), lease, seq: 1, kind: 'sync', source_format: draft_source_format }
  const acquire = { id: command.id, expected_epoch: 1, page_id: lease.page_id, token: lease.token }
  it('strips the checked editor version from service inputs', () => {
    const format = { source_format: draft_source_format }
    expect(draft_schema.create.parse({ request_id: command.id, ... format })).toEqual({ request_id: command.id })
    expect(draft_schema.create.safeParse(format).success).toBe(false)
    expect(draft_schema.get.parse({ story_id: 1, ... format })).toEqual({ story_id: 1 })
    expect(draft_schema.acquire.parse({ ... acquire, ... format })).toEqual(acquire)
    expect(draft_schema.command.parse(command)).toEqual({ id: command.id, lease, seq: 1, kind: 'sync' })
  })
  it('accepts empty or unfinished autosave and a final snapshot with release', () => {
    for (const source of ['', '<good>unfinished']) {
      expect(draft_schema.command.parse({ ... command, source }).source).toBe(source)
      expect(draft_schema.command.parse({ ... command, kind: 'release', source }).source).toBe(source)
    }
  })
  it.each([undefined, 'archive-html', 'stml-id'])('rejects a stale editor (%s) with a public refresh message', (source_format) => {
    for (const result of [
      draft_schema.create.safeParse({ request_id: command.id, source_format }),
      draft_schema.get.safeParse({ id: command.id, source_format }),
      draft_schema.acquire.safeParse({ ... acquire, source_format }),
      draft_schema.command.safeParse({ ... command, source_format, markdown: 'old text', base_title_revision: null }),
    ])
      expect(result.error?.issues[0]).toMatchObject({ code: 'custom', message: draft_upgrade_message })
  })
  it('requires a confirmed revision for publish/reset and cannot combine publication with replacement text', () => {
    for (const kind of ['publish', 'reset']) {
      expect(draft_schema.command.safeParse({ ... command, kind }).success).toBe(false)
      expect(draft_schema.command.safeParse({ ... command, kind, expected_revision: 1 }).success).toBe(true)
      expect(draft_schema.command.safeParse({ ... command, kind, expected_revision: 1, source: 'replacement' }).success).toBe(false)
    }
  })
  it('rejects malformed lease identities, unsafe counters and ambiguous targets', () => {
    expect(draft_schema.command.safeParse({ ... command, lease: { ... lease, token: 'short' } }).success).toBe(false)
    expect(draft_schema.command.safeParse({ ... command, seq: 0 }).success).toBe(false)
    expect(draft_schema.command.safeParse({ ... command, seq: Number.MAX_SAFE_INTEGER + 1 }).success).toBe(false)
    expect(draft_schema.acquire.safeParse({ ... acquire, expected_epoch: Number.MAX_SAFE_INTEGER, source_format: command.source_format }).success).toBe(false)
    expect(draft_schema.get.safeParse({ id: command.id, story_id: 1, source_format: draft_source_format }).success).toBe(false)
    expect(draft_schema.get.safeParse({ source_format: draft_source_format }).success).toBe(false)
  })
  it('never strips a legacy save into a heartbeat, even with the new format marker', () => {
    for (const kind of ['sync', 'release']) {
      for (const obsolete of [{ markdown: 'body' }, { source: '', markdown: 'old' }, { base_namespace_revision: null }, { base_title_revision: 1 }, { confirm_reference_history: 'old' }])
        expect(draft_schema.command.safeParse({ ... command, kind, ... obsolete }).success).toBe(false)
    }
  })
})

describe('account request boundaries', () => {
  const registration = { terms: { accepted: true, version_id: '1', content_hash: 'a'.repeat(64), submission_id: '10000000-0000-4000-8000-000000000001' }, username: '蠢猪_1号', phone: '13800138000', password: 'Example!842', confirm_password: 'Example!842', otp: '123456' }
  it('validates password confirmation even when an administrator selects the account', () => {
    const reset = { operate_for: 42, new_password: 'Example!842', confirm_new_password: 'Example!842' }
    const schema = api_schema.profile.reset_password_for
    expect(schema.parse(reset)).toEqual(reset)
    expect(schema.safeParse({ ... reset, confirm_new_password: 'Example!843' }).error?.issues)
      .toMatchObject([{ path: ['confirm_new_password'], message: '两次输入的密码不一致' }])
  })

  it('requires affirmative version-bound acceptance for registration', () => {
    for (const terms of [undefined, { ... registration.terms, accepted: false }, { ... registration.terms, content_hash: '' }])
      expect(api_schema.auth.register.safeParse({ ... registration, terms }).success).toBe(false)
  })
  const message = (username: string) => api_schema.auth.register.safeParse({ ... registration, username }).error?.issues[0]?.message
  it('rejects development phone numbers outside Nuxt dev mode', () => {
    const phone = '10000000000'
    expect(api_schema.auth.login_with_phone.safeParse({ phone, otp: '123456' }).success).toBe(false)
    expect(api_schema.auth.send_otp.safeParse({ phone, purpose: 'login' }).success).toBe(false)
  })
  it.each(['蠢猪', 'stupig-tv', 'user_01', 'ｓｔｕｐｉｇ１２３', '猪！？（笑）', '《蠢猪》。', 'a1', '１２３a',
    '猪\u302A1', 'a\u302B２', '4\u302C２_', '4\u302D２-', '４\u302E２！', '１\u302F２＿', '猪\u{16FF0}1', 'a\u{16FF1}２',
    '猪〇〡1', 'a〢３', '〣〤_', '〥〦-', '〧〨！', '〩\u302F＿'])('accepts the username %s', (username) => {
    expect(message(username)).toBeUndefined()
  })
  it.each(['a b', 'a\u3000b', 'tab\tname', 'a@b', 'a.b', '🐷🐷', 'café', 'a/b', '4\u0301２'])('rejects characters outside the username alphabet: %j', (username) => {
    expect(message(username)).toBe('用户名只能包含中英文、数字、横杠、下划线和全角字符')
  })
  it.each(['13800138000', '42', '１２３', '4２'])('rejects the all-digit username %s', (username) => {
    expect(message(username)).toBe('用户名不能是纯数字')
  })
  it.each(['〇〡〢〣〤〥〦〧〨〩', '138〇0138000', '１２〡３', '4〨２〩\u302F'])('rejects equivalent numeric forms in the username %j', (username) => {
    expect(message(username)).toBe('用户名不能是纯数字')
  })
  it.each(['13800138000\u302A', '１２３\u302B', '4\u302C２\u302D', '\u302E1\u302F2', '1\u{16FF0}2', '１\u{16FF1}２'])('does not treat combining marks as meaningful text in the numeric username %j', (username) => {
    expect(message(username)).toBe('用户名不能是纯数字')
  })
  it('carries the submit-time captcha through registration and phone login', () => {
    const captcha = { turnstile_token: 'verified' }
    expect(api_schema.auth.register.parse({ ... registration, ... captcha })).toMatchObject(captcha)
    expect(api_schema.auth.login_with_phone.parse({ phone: '13800138000', otp: '123456', ... captcha })).toMatchObject(captcha)
  })
})
