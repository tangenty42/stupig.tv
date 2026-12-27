import type { Page, Request } from '@playwright/test'
import type { mine } from '@server/services/policy-decisions.service'
import type { ResultSetHeader } from 'mysql2/promise'
import { randomUUID } from 'node:crypto'
import { expect } from '@playwright/test'
import mysql from 'mysql2/promise'
import { policy_stml_source } from '../../server/shared/policies'
import { ready_to_interact } from './e2e-browser'

// Preset policies are shared across suites. Create a separate entry as a migration would.
export async function seed_policy(key: string, kind: 'document' | 'notice' | 'agreement') {
  const database = process.env.MYSQL_DATABASE ?? ''
  const host = process.env.MYSQL_HOST
  expect(database).toMatch(/^stupig_e2e_[a-f\d]{32}$/)
  expect(['127.0.0.1', 'localhost']).toContain(host)
  const connection = await mysql.createConnection({ host, port: Number(process.env.MYSQL_PORT), user: process.env.MYSQL_USER,
    password: process.env.MYSQL_PASSWORD, database })
  try {
    await connection.beginTransaction()
    const [entry] = await connection.execute<ResultSetHeader>('INSERT INTO content_entries(kind,`key`) VALUES(?,?)', ['legal', key])
    await connection.execute('INSERT INTO policies(kind,sort_order,entry_id) VALUES(?,30,?)', [kind, entry.insertId])
    await connection.execute('INSERT INTO content_legal_workspaces(entry_id) VALUES(?)', [entry.insertId])
    await connection.commit()
  }
  finally {
    await connection.end()
  }
}

export function policy_mutation_input<T>(request: Request, operation: string): T | undefined {
  const url = new URL(request.url())
  const index = url.pathname.split('/').at(- 1)?.split(',').indexOf(`admin.policies.${operation}`) ?? - 1
  if (index < 0 || request.method() !== 'POST')
    return undefined
  const body = request.postDataJSON()
  return url.searchParams.has('batch') ? body[index] : body
}

export async function policy_versions(page: Page, key: string) {
  const response = await page.request.get('/api/trpc/admin.policies.versions', { params: { input: JSON.stringify({ key }) }, maxRetries: 1 })
  expect(response.ok()).toBe(true)
  return (await response.json()).result.data as { id: string, version: number | null, revision: number, source: string, restored_id: string | null }[]
}

export async function policy_draft(page: Page, key: string) {
  const versions = await policy_versions(page, key)
  return versions.find(row => row.version === null)
}

export async function open_policy_editor(page: Page, key: string) {
  await page.goto(`/legal/${key}/edit`)
  await ready_to_interact(page)
  const editor = page.getByRole('textbox', { name: '协议 STML 编辑器', exact: true })
  await expect(editor).toBeVisible()
  return editor
}

export async function publish_sample(page: Page, key: string, title: string, mode: 'renew' | 'document' | 'keep' = 'renew', base_id: string | null = null) {
  const base = { key, base_id }
  const text = { title, summary: '浏览器测试样稿，仅用于隔离验证', source: '<p>隔离测试正文</p>', change_summary: '首次发布', scope: { audience: '参与者', fields: '访问记录', purpose: '验证', retention: '测试期间' } }
  const editor = { key, page_id: randomUUID(), token: randomUUID() }
  const ownership = await page.request.post('/api/trpc/admin.policies.editLease', { data: editor })
  expect(ownership.ok()).toBe(true)
  const { owned, epoch } = (await ownership.json()).result.data
  expect(owned).toBe(true)
  const save = await page.request.post('/api/trpc/admin.policies.saveDraft', {
    data: { ... base, revision: 0, source_format: 'stml-id', source: policy_stml_source(text), lease: { page_id: editor.page_id, token: editor.token, epoch } },
  })
  expect(save.ok()).toBe(true)
  const { id, revision } = (await save.json()).result.data
  const released = await page.request.post('/api/trpc/admin.policies.editLease', { data: { ... editor, release: true } })
  expect(released.ok()).toBe(true)
  const preview = await page.request.post('/api/trpc/admin.policies.preview', { data: { ... base, draft_id: id, revision,
    source: policy_stml_source(text), for_publication: true } })
  expect(preview.ok()).toBe(true)
  const { publication_hash } = (await preview.json()).result.data
  const result = await page.request.post('/api/trpc/admin.policies.publish', { data: { ... base, draft_id: id, revision,
    publication_hash, reason: '浏览器测试', mode, effective_at: null, submission_id: randomUUID() } })
  expect(result.ok()).toBe(true)
}

export async function policy_choices(page: Page): ReturnType<typeof mine> {
  const response = await page.request.get('/api/trpc/policies.mine')
  expect(response.ok()).toBe(true)
  return (await response.json()).result.data
}

// The account lifecycle test can publish terms after the shared user is created.
export async function answer_pending_terms(page: Page) {
  const choices = await policy_choices(page)
  if (choices.items.some(item => item.key === 'terms' && item.pending))
    await answer_sample(page, 'terms', choices)
}

export async function answer_sample(page: Page, key: string, choices?: Awaited<ReturnType<typeof mine>>) {
  const { items, user_id } = choices ?? await policy_choices(page)
  const item = items.find(i => i.key === key)
  if (! item)
    throw new Error(`Missing policy ${key}`)
  const result = await page.request.post('/api/trpc/policies.decide', { data: { key, user_id, decision: 'accepted', previous: item.previous, version_id: item.id, content_hash: item.content_hash, submission_id: randomUUID(), source: 'settings' } })
  expect(result.ok()).toBe(true)
}
