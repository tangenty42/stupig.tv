import { ApiError } from '@server/errors/ApiError'
import { z } from 'zod'

export const image_object_identity = z.strictObject({
  key: z.string().regex(/^content\/att\/[\w/.-]+$/).max(512),
  etag: z.string().min(1).max(255), version_id: z.string().min(1).max(255),
  size: z.number().int().positive(),
})

export function image_original_key(group: string, attempt: string) {
  if (! /^[\da-f]{32}$/.test(group) || ! /^[\da-f]{32}$/.test(attempt))
    throw new ApiError(400, '原图归档标识无效')
  return `content/att/originals/${group}/${attempt}`
}
