import type { ContentAttachmentWorkspace } from '@shared/types/content'
import { randomUUID } from 'node:crypto'
import { expect } from '@playwright/test'
import { content_mutation, content_query, login, ready_to_interact, test } from '../support/e2e-browser'
import { publish_sample, seed_policy } from '../support/policies'

test('empty releases skip folders and an empty user directory freezes under its original ID', async ({ page }) => {
  await login(page, undefined, undefined, ready_to_interact)
  for (const empty of [true, false]) {
    const key = empty ? 'emptyfiles' : 'emptyfolder'
    await seed_policy(key, 'document')
    const item = await page.request.get('/api/trpc/admin.policies.item', { params: { input: JSON.stringify({ key }) } })
    const scope_id = Number((await item.json()).result.data.entry_id)
    const nodes = async () => (await content_query<ContentAttachmentWorkspace>(page, 'getAttachmentWorkspace', { id: scope_id })).nodes!
    const [current] = await nodes()
    expect(current?.system_folder).toBe('current')
    const mkdir = (parent_id: number) => ({ operation: 'create_folder', scope_id, current_id: parent_id, request_id: randomUUID(), parent_id, name: 'current' })
    if (! empty)
      await content_mutation(page, 'executeWorkspaceCommand', mkdir(current!.id))
    const child = (await nodes()).find(node => ! node.system_folder)
    await publish_sample(page, key, key, 'document')
    const after = await nodes()
    const next = after.find(node => node.system_folder === 'current')!
    expect(next.id).not.toBe(current!.id)
    expect(after.filter(node => node.system_folder === 'version')).toHaveLength(empty ? 0 : 1)
    const stale = await page.request.post('/api/trpc/content.executeWorkspaceCommand', { data: mkdir(current!.id) })
    expect(stale.status()).toBe(409)
    if (child) {
      await content_mutation(page, 'executeWorkspaceCommand', mkdir(next.id))
      expect(await nodes()).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: child.id, path: 'v1/current', frozen_at_version: 1 }),
        expect.objectContaining({ path: 'current/current', parent_id: next.id }),
      ]))
    }
  }
})
