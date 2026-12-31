import * as manage from '@server/services/content/kinds/legal/policy-admin.service'
import { choice, decide_policy, mine, receipt, version_decisions, withdrawal } from '@server/services/policy-decisions.service'
import { directory, get_managed_version, get_public, public_versions } from '@server/services/policy-store'
import { permission_procedure, protected_procedure, public_procedure, router } from '@server/trpc/init'
import { draft_request } from '@server/trpc/schemas'
import { policy_id } from '@shared/policies'
import * as z from 'zod'

const public_input = manage.key_input.extend({ version: z.number().int().positive().optional() })
export const policy_router = router({
  listPublic: public_procedure.query(directory),
  versions: public_procedure.input(manage.key_input).query(({ input }) => public_versions(input.key)),
  getPublic: public_procedure.input(public_input).query(({ input }) => get_public(input.key, input.version)),
  mine: protected_procedure.query(({ ctx }) => mine(ctx.auth_user.id, ctx.auth_user.session_id)),
  versionDecisions: protected_procedure.input(manage.key_input).query(({ ctx, input }) => version_decisions(ctx.auth_user.id, input.key)),
  receipt: protected_procedure.input(z.strictObject({ submission_id: z.uuidv4() })).mutation(async ({ ctx, input }) => {
    const row = await receipt(ctx.auth_user.id, input.submission_id)
    return row ? { id: String(row.id) } : null
  }),
  // Audit the write independently of the subsequent refresh. Keep answers in the decision ledger.
  decide: protected_procedure.input(choice).mutation(({ ctx, input }) => decide_policy(ctx.auth_user.id, input)),
  withdraw: protected_procedure.input(withdrawal).mutation(({ ctx, input }) => decide_policy(ctx.auth_user.id, input)),
})
const full = permission_procedure('policy_access', 'full')
export const manage_policy_router = router({
  getVersion: full.input(public_input).query(({ input }) => get_managed_version(input.key, input.version)),
  list: full.input(manage.list_input).query(({ input }) => manage.list_policies(input)),
  item: full.input(manage.key_input).query(({ input }) => manage.get_policy_item(input.key)),
  versions: full.input(manage.key_input).query(({ input }) => manage.versions(input.key)),
  overview: full.input(manage.key_input).query(({ input }) => manage.overview(input.key)),
  authoredSource: full.input(manage.authored_source_input).query(({ input }) => manage.policy_source_for_editing(input)),
  stats: full.input(public_input).query(({ input }) => manage.stats(input.key, input.version)),
  editLease: full.input(draft_request(manage.edit_input.shape)).mutation(({ ctx, input }) => manage.edit_policy_lease(ctx.auth_user, input)),
  saveDraft: full.input(draft_request(manage.draft_input.shape)).mutation(({ ctx, input }) => manage.save_draft(ctx.auth_user, input)),
  discardDraft: full.input(draft_request(manage.discard_input.shape)).mutation(({ ctx, input }) => manage.discard_draft(input, ctx.auth_user)),
  preview: full.input(draft_request(manage.preview_input.shape)).mutation(({ input }) => manage.preview(input)),
  publish: full.input(draft_request(manage.publish_input.shape)).mutation(({ ctx, input }) => manage.publish(ctx.auth_user, input)),
  cancelSchedule: full.input(manage.key_input.extend({ id: policy_id })).mutation(({ ctx, input }) => manage.cancel(ctx.auth_user, input.key, input.id)),
})
