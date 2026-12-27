import { draft_upgrade_message, story_draft_format } from '@shared/content-draft'
import { upload_part_schema, upload_session_schema } from '@shared/content/attachments/upload'
import { security_actions } from '@shared/device-observation'
import { is_valid_permission_grant, normalize_permission_grants } from '@shared/permissions'
import { registration_terms } from '@shared/policies'
import { form_schema, phone_schema } from '@shared/schemas'
import { settings } from '@shared/settings'
import * as z from 'zod'

const captcha_input = z.object({
  turnstile_token: z.string().max(2048).optional(),
})
const sign_in_input = captcha_input.extend({
  device_proof: z.string().min(1).max(110).optional(),
  event_id: z.uuidv4().optional(),
  collection_failure_receipt: z.string().regex(/^[\w-]{42}[AEIMQUYcgkosw048]$/u).optional(),
}).refine(value => ! (value.event_id && value.collection_failure_receipt), '设备验证结果冲突，请重试')

const operate_for_input = z.object({
  operate_for: z.coerce.number().int().positive(),
})

const public_id_input = z.object({
  id: z.coerce.number().int().positive(),
})

const attachment_read_target = z.strictObject({ id: z.number().int().positive(), version: z.string().regex(/^[\da-f]{64}$/) })

const permission_grant_input = z.object({
  field: z.string(),
  level: z.string(),
}).refine(grant => is_valid_permission_grant(grant.field, grant.level), '权限项不合法')

const draft_id = z.string().regex(/^[a-f0-9]{32}$/)
const draft_lease = z.object({ page_id: draft_id, epoch: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), token: z.string().regex(/^[a-f0-9]{64}$/) })
// Validate the editor contract before a stale save could be mistaken for a heartbeat.
const draft_request = z.strictObject({
  source_format: z.custom<typeof story_draft_format>(value => value === story_draft_format, { error: draft_upgrade_message }),
})

function draft_payload<T extends { source_format: typeof story_draft_format }>({ source_format: _format, ... input }: T) {
  return input
}

export const draft_schema = {
  create: draft_request.extend({ request_id: draft_id }).transform(draft_payload),
  get: draft_request.extend({ id: draft_id.optional(), story_id: z.number().int().positive().optional(), lease: draft_lease.optional() })
    .refine(value => !! value.id !== !! value.story_id, '必须指定一份草稿')
    .transform(draft_payload),
  acquire: draft_request.extend({ id: draft_id, expected_epoch: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1), page_id: draft_id, token: z.string().regex(/^[a-f0-9]{64}$/) })
    .transform(draft_payload),
  command: draft_request.extend({
    id: draft_id, lease: draft_lease, seq: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    kind: z.enum(['sync', 'release', 'publish', 'reset', 'delete']),
    source: z.string().max(settings.app.content.kinds.story.sourceMaxBytes * 2).optional(),
    expected_revision: z.number().int().positive().optional(),
  }).refine(value => (value.source === undefined || ['sync', 'release'].includes(value.kind)) && (! ['publish', 'reset'].includes(value.kind) || value.expected_revision !== undefined), '草稿命令与正文或确认版本不匹配')
    .transform(draft_payload),
}

export const api_schema = {
  auth: {
    register: z.intersection(form_schema.register, sign_in_input.safeExtend({ terms: registration_terms })),
    login_with_password: z.intersection(form_schema.login_with_password, sign_in_input),
    login_with_phone: z.intersection(form_schema.login_with_phone, sign_in_input),
    prepare_security: captcha_input.extend({ action: z.enum(security_actions) }).strict(),
    send_otp: z.intersection(z.object({
      phone: phone_schema.optional(),
      purpose: z.enum(['register', 'login', 'change_password', 'verify_old_phone', 'change_phone']),
    }), sign_in_input),
    otp_cooldown: z.object({
      phone: phone_schema,
    }).optional(),
  },

  profile: {
    get: public_id_input,
    update_birthday: z.object({
      ... form_schema.profile_birthday_update.shape,
      operate_for: z.coerce.number().int().positive().optional().nullable(),
    }),
    get_sessions: operate_for_input.partial().optional(),
    force_logout_session: z.object({
      id: z.coerce.number().int().positive(),
      operate_for: z.coerce.number().int().positive().optional(),
    }),
    reset_password_for: z.intersection(operate_for_input, form_schema.profile_operate_password_reset),
    set_initial_password: z.intersection(form_schema.profile_set_initial_password, z.object({ expected_user_id: z.number().int().positive() })),
    change_password: z.intersection(form_schema.profile_change_password, captcha_input),
    change_password_by_otp: z.intersection(form_schema.profile_change_password_by_otp, captcha_input),
    change_phone_for: operate_for_input.extend(form_schema.profile_operate_phone_change.shape),
    change_phone: z.intersection(form_schema.profile_change_phone, captcha_input),
    upload_avatar: z.instanceof(FormData),
    delete_avatar: operate_for_input.partial().optional(),
  },

  admin: {
    storage_audit_findings: z.object({
      page: z.number().int().positive().default(1),
      page_size: z.number().int().min(1).max(154800).default(10),
      kinds: z.array(z.string().min(1).max(40)).max(32).optional(),
    }),
    list_users: z.object({
      page: z.coerce.number().int().positive().default(1),
      page_size: z.coerce.number().int().positive().default(10),
      filter: z.string().optional(),
    }),
    set_banned: public_id_input.extend({ banned: z.boolean() }),
    force_logout: public_id_input,
    set_verification: public_id_input.extend({
      is_verified: z.boolean(),
      verified_note: z.string().trim().max(255, '认证说明最多 255 个字符').nullish(),
    }),
    set_role: public_id_input.extend({
      is_admin: z.boolean(),
    }),
    set_permissions: public_id_input.extend({
      permissions: z.array(permission_grant_input).max(100).transform(grants => normalize_permission_grants(grants)),
    }),
  },

  content: {
    delete_impact: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('story'), id: z.number().int().positive() }),
      z.object({ kind: z.literal('attachment'), id: z.number().int().positive(), targets: z.array(z.number().int().positive()).min(1).max(settings.app.content.attachment.workspace.batchLimit) }),
    ]),
    upload_session: upload_session_schema,
    upload_session_part: upload_part_schema,
    get_attachment_workspace: public_id_input,
    get_story_visitors: public_id_input,
    record_story_visit: public_id_input,
    get_story_body: public_id_input.extend({ base_representation_version: z.string().regex(/^[\da-f]{64}$/).optional() }),
    image_editor_source: attachment_read_target,
    sign_attachment_download: attachment_read_target.extend({
      story_id: z.coerce.number().int().positive(),
      file_name: z.string().min(1).max(267),
      role: z.enum(['display', 'original']).default('display'),
    }),
  },
}
