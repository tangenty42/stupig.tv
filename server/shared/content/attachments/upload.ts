import { settings } from '@shared/settings'
import { z } from 'zod'
import { error_policy_schema, privacy_digest_schema, workspace_target_schema } from '../../content-workspace'
import { attachment_mime_type, attachment_name_without_private_suffix } from '../attachment-path'

const image_save_mode_schema = z.enum(['copy', 'overwrite'])
export type ImageSaveMode = z.infer<typeof image_save_mode_schema> | 'redacted'
export const image_job_mode_schema = image_save_mode_schema.or(z.literal('upload'))
const upload_purpose_schema = z.enum(['create', 'replace']).default('create')
export const image_source_schema = z.strictObject({ id: z.number().int().positive(), revision: z.number().int().positive(), node_revision: z.number().int().positive(), key: z.string().min(1).max(512), is_private: z.boolean() })
const mime_type_schema = z.string().min(1).max(255).regex(/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/)
export const upload_intent_schema = z.strictObject({
  current_id: z.number().int().negative().optional(),
  scope_id: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), operation: z.literal('upload'),
  target_path: z.string().min(1).max(255), target_location: z.literal('aliyun'), target_access: z.enum(['public', 'private']),
  expected_size: z.number().int().positive().max(settings.app.content.attachment.upload.maxSizeMb * 1024 ** 2),
  // Existing durable intents may carry this field; uploads no longer require or compare it.
  mime_type: mime_type_schema.optional(),
  purpose: upload_purpose_schema,
  target_parent_id: z.number().int().positive().optional(),
  target_name: z.string().min(1).optional(),
  source: workspace_target_schema.optional(),
  image: z.strictObject({ mode: image_job_mode_schema, source: image_source_schema.nullable(), original_name: z.string().min(1).max(255), original_mime: z.string().min(1).max(255), input_basis: z.enum(['display', 'original']).optional(), redaction: z.literal(true).optional() }).optional(),
})
export const upload_batch_schema = z.strictObject({
  current_id: z.number().int().negative().optional(),
  request_id: z.uuid(), scope_id: z.number().int().positive(),
  on_error: error_policy_schema.default(() => error_policy_schema.parse({})),
  privacy_digest: privacy_digest_schema.optional(),
  entries: z.array(z.strictObject({
    path: z.string().max(4096), size: z.number().int().nonnegative(),
    // Existing folder containing selection_root (or path for a single file).
    // Omission addresses the workspace root, including the legal current_id.
    destination_id: z.number().int().positive().optional(),
    purpose: upload_purpose_schema, access: z.enum(['public', 'private']).default('public'),
    source: workspace_target_schema.optional(),
    image_mode: image_save_mode_schema.optional(),
    image_input_basis: z.enum(['display', 'original']).optional(),
    save_as_redaction: z.literal(true).optional(),
    original_name: z.string().min(1).max(255).optional(),
    content_type: z.string().max(255).optional(),
    selection_root: z.string().min(1).max(4096).optional(),
  }).refine(entry => ! entry.selection_root || (entry.purpose === 'create' && entry.path.startsWith(`${entry.selection_root}/`)), '所选目录与文件路径不一致')
    .refine(entry => ! entry.save_as_redaction || entry.image_mode === 'copy', '只有图片副本可另存为删减版')
    .refine(entry => entry.image_mode
      ? !! entry.source && ! entry.selection_root && entry.purpose === (entry.image_mode === 'copy' ? 'create' : 'replace')
      : !! entry.source === (entry.purpose === 'replace'), '上传操作的源目标不一致'))
    .min(1).max(settings.app.content.attachment.workspace.batchLimit),
}).refine(batch => batch.entries.every(entry => entry.purpose === batch.entries[0]?.purpose), '同一批次只能包含一种操作')
export type UploadBatch = z.infer<typeof upload_batch_schema>

/** The selected file, never a replacement's retained logical extension, owns its type. */
export function upload_content_mime(entry: Pick<UploadBatch['entries'][number], 'original_name' | 'path' | 'content_type'>) {
  const declared = entry.content_type?.split(';')[0]?.trim().toLowerCase()
  return mime_type_schema.safeParse(declared).success && declared !== 'application/octet-stream' ? declared! : attachment_mime_type(attachment_name_without_private_suffix(entry.original_name ?? entry.path))
}
export const upload_session_schema = z.strictObject({ session_id: z.string().regex(/^[\da-f]{32}$/) })
export const upload_part_schema = upload_session_schema.extend({ part: z.number().int().min(1).max(10_000), md5: z.string().regex(/^[A-Z0-9+/]{22}==$/i) })
