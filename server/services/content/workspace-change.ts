import { z } from 'zod'

/** Internal receipt metadata. An empty change represents a no-op. */
export const workspace_change_schema = z.object({
  attachments: z.boolean().optional(),
  story: z.boolean().optional(),
  stories: z.boolean().optional(),
  uploads: z.boolean().optional(),
  upload_sessions: z.array(z.string()).optional(),
})
export type WorkspaceChange = z.infer<typeof workspace_change_schema>
