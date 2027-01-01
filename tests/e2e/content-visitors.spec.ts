import type { Page } from '@playwright/test'
import { expect } from '@playwright/test'
import { content_mutation, content_query, create_story, login, logout, ready, test } from '../support/e2e-browser'
import { answer_sample, publish_sample } from '../support/policies'

test('each visible anonymous page counts once and visitor failures leave the story readable', async ({ page }) => {
  await login(page)
  const device = async () => (await page.context().cookies()).find(cookie => cookie.name === 'stupig_identity')
  const issued = await device()
  expect(issued).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Lax', path: '/' })
  expect(issued?.value).toMatch(/^v1\.[\da-f-]{36}\.\d+\.[\w-]{43}$/)
  expect(await page.evaluate(() => document.cookie.includes('stupig_identity='))).toBe(false)
  const uuid = issued!.value.split('.')[1]!
  const legacy = { ... issued!, httpOnly: false, value: uuid }
  await page.context().addCookies([legacy])
  await page.reload()
  const upgraded = await device()
  expect(upgraded?.httpOnly).toBe(true)
  if (Date.now() < Date.parse('2027-01-14T00:00:00Z'))
    expect(upgraded?.value.split('.')[1]).toBe(uuid)
  else
    expect(upgraded?.value.split('.')[1]).not.toBe(uuid)
  const { id } = await create_story(page, '<p>Independent story body</p>')
  await logout(page)
  expect((await device())?.value).toBe(upgraded?.value)
  const total = page.locator('.story-header .story-views')
  await page.goto(`/story/${id}`)
  await expect(total).toHaveText('浏览量1')
  const response = await page.reload()
  const initial = await page.evaluate(html => new DOMParser().parseFromString(html, 'text/html').querySelector('.story-header .story-views')?.textContent, await response!.text())
  expect(initial).toBe('浏览量1')
  await expect(total).toHaveText('浏览量2')
  await page.context().addCookies([legacy])
  await page.reload()
  await expect(total).toHaveText('浏览量3')
  expect((await device())?.value.split('.')[1]).not.toBe(uuid)
  await page.route('**/*recordStoryVisit*', route => route.abort())
  const failed = page.waitForEvent('requestfailed', request => request.url().includes('recordStoryVisit'))
  await page.reload()
  await failed
  await expect(page.locator('.story-body')).toContainText('Independent story body')
})

async function query(page: Page, method: string, input?: object) {
  const params = input ? { input: JSON.stringify(input) } : undefined
  const response = await page.request.get(`/api/trpc/${method}`, { params })
  expect(response.ok(), method).toBe(true)
  return (await response.json()).result.data
}

async function mutate(page: Page, method: string, data: object) {
  const response = await page.request.post(`/api/trpc/${method}`, { data })
  expect(response.ok(), method).toBe(true)
  return (await response.json()).result.data
}

test('sharing is mutual, revocable and independent of private sessions and public views', async ({ page, browser, baseURL }) => {
  await login(page)
  const admin = await query(page, 'profile.getMe')
  const { id } = await create_story(page)
  await page.goto('/legal')
  await ready(page)
  await publish_sample(page, 'story_visits', '档案访客记录')
  await publish_sample(page, 'presence', '在线状态与最近活跃')
  const story = { id: Number(id) }
  const context = await browser.newContext({ baseURL })
  const other = await context.newPage()
  const view = (actor: Page) => content_mutation(actor, 'recordStoryVisit', story)
  const stats = (actor: Page) => content_query<{ total: number, sharing: boolean | null, latest_user: { id: number, last_viewed_at: string } | null }>(actor, 'getStoryVisitors', story)
  async function server_header() {
    const response = await page.request.get(`/story/${id}`)
    expect(response.ok()).toBe(true)
    expect(response.headers()['cache-control']).toContain('no-store')
    return page.evaluate((html) => {
      const doc = new DOMParser().parseFromString(html, 'text/html')
      return {
        total: doc.querySelector('.story-header .story-views')?.textContent,
        visitor: doc.querySelector('.story-visitors a')?.getAttribute('href') ?? null,
        time: doc.querySelector('.story-visitors time')?.getAttribute('datetime') ?? null,
      }
    }, await response.text())
  }
  const withdrawal = async (actor: Page, user_id: number, key: string) => {
    const { items } = await query(actor, 'policies.mine')
    const row = items.find((item: { key: string }) => item.key === key)
    return { user_id, key, submission_id: crypto.randomUUID(), version_id: row.id, content_hash: row.content_hash, previous: row.previous }
  }
  const share = async (actor: Page, user_id: number, feature: 'visits' | 'presence', enabled: boolean) => {
    const key = feature === 'visits' ? 'story_visits' : 'presence'
    return enabled ? answer_sample(actor, key) : mutate(actor, 'policies.withdraw', await withdrawal(actor, user_id, key))
  }
  const hidden = { is_online: null, last_seen_at: null }
  try {
    expect(await view(other)).toMatchObject({ total: 1, latest_user: null })
    await login(other, 'user')
    const reader = await query(other, 'profile.getMe')
    const reader_card = async () => (await query(page, 'admin.listUsers', { filter: `id = ${reader.id}` })).users[0]
    expect(await reader_card()).toMatchObject({ is_online: null, last_online_at: null })
    expect(await reader_card()).not.toHaveProperty('last_login_at')
    expect(reader).not.toHaveProperty('social_privacy')
    expect((await query(other, 'policies.mine')).items).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'presence', answer: null }),
      expect.objectContaining({ key: 'story_visits', answer: null }),
    ]))
    expect(reader.is_online).toBe(true)
    expect((await query(other, 'profile.getSessions')).records.length).toBeGreaterThan(0)
    expect(await query(page, 'profile.get', { id: reader.id })).toMatchObject(hidden)
    expect(await view(page)).toMatchObject({ total: 2, latest_user: null })
    const impersonation = await page.request.post('/api/trpc/policies.withdraw', {
      data: await withdrawal(page, reader.id, 'story_visits'),
    })
    expect(impersonation.status()).toBe(403)
    await page.goto(`/story/${id}`)
    await ready(page)
    const prompt = page.getByRole('dialog', { name: '隐私与协议' })
    await expect(prompt).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(prompt).toBeVisible()
    for (const key of ['story_visits', 'presence']) {
      const step = prompt.filter({ has: page.locator(`a[href^="/legal/${key}/"]`) })
      await step.getByRole('button', { name: '不同意，不开启共享' }).click()
    }
    await expect(prompt).toBeHidden()
    await expect(page.locator('.story-header .story-views')).toBeVisible()
    await expect(page.getByRole('link', { name: '访客设置' })).toHaveCount(0)
    const settings = await page.context().newPage()
    await settings.goto('/legal/story_visits/latest')
    await ready(settings)
    const visit_choice = settings.getByRole('group', { name: '档案访客记录' })
    await visit_choice.getByRole('button', { name: '同意，开启共享' }).click()
    await expect(visit_choice.getByRole('button', { pressed: true })).toHaveText('我已开启共享')
    await settings.close()
    expect(await stats(page)).toMatchObject({ sharing: true, latest_user: null })
    await expect(page.locator('.story-visitors')).toHaveCount(0)
    expect(await view(page)).toMatchObject({ total: 4, sharing: true, latest_user: null })
    expect(await view(other)).toMatchObject({ total: 5, latest_user: null })
    expect(await content_query(other, 'getStoryVisitors', { ... story, exclude_user_id: admin.id })).toMatchObject({ latest_user: null })
    await share(other, reader.id, 'visits', true)
    expect(await stats(other)).toMatchObject({ total: 5, sharing: true, latest_user: { id: admin.id } })
    await view(other)
    expect(await view(other)).toMatchObject({ total: 7, sharing: true, latest_user: { id: admin.id } })
    const current = await stats(page)
    expect(current).toMatchObject({ sharing: true, latest_user: { id: reader.id } })
    expect(await server_header()).toEqual({ total: '浏览量7', visitor: `/u/${reader.id}`, time: current.latest_user?.last_viewed_at })
    expect(await stats(page)).toMatchObject({ total: 7 })
    expect(await query(other, 'profile.get', { id: admin.id })).toMatchObject(hidden)

    await page.goto('/legal/presence/latest')
    await ready(page)
    const presence = page.getByRole('group', { name: '在线状态与最近活跃' })
    await expect(presence).toContainText('我已拒绝共享')
    await presence.getByRole('button', { name: '同意，开启共享' }).click()
    await expect(presence).toContainText('已开启共享')
    expect(await query(other, 'profile.get', { id: admin.id })).toMatchObject(hidden)
    await share(other, reader.id, 'presence', true)
    // Both accounts must be active after the later opt-in. Sessions have second precision.
    await expect.poll(async () => {
      await Promise.all([query(page, 'presence.ping'), query(other, 'presence.ping')])
      return (await query(other, 'profile.get', { id: admin.id })).is_online
    }).toBe(true)
    expect(await query(other, 'profile.get', { id: admin.id })).toMatchObject({ is_online: true })
    expect(await query(page, 'profile.get', { id: reader.id })).toMatchObject({ is_online: true })
    expect(await reader_card()).toMatchObject({ is_online: true, last_online_at: expect.any(String) })
    await share(other, reader.id, 'presence', false)
    expect(await reader_card()).toMatchObject({ is_online: null, last_online_at: null })
    expect(await query(page, 'profile.get', { id: reader.id })).toMatchObject(hidden)
    expect(await query(other, 'profile.get', { id: admin.id })).toMatchObject(hidden)
    expect((await query(other, 'profile.getMe')).last_seen_at).toBeTruthy()
    expect(await stats(other)).toMatchObject({ latest_user: { id: admin.id } })
    await page.goto('/legal/story_visits/latest')
    await ready(page)
    const sharing = page.getByRole('group', { name: '档案访客记录' })
    const withdraw = sharing.getByRole('button', { name: '撤回共享' })
    await withdraw.click()
    await expect(page.getByRole('button', { name: '取消', exact: true })).toBeVisible()
    await expect(withdraw).toHaveAttribute('aria-pressed', 'false')
    await page.getByRole('button', { name: '取消', exact: true }).click()
    await expect(sharing.getByRole('button', { pressed: true })).toHaveText('我已开启共享')
    expect(await stats(page)).toMatchObject({ latest_user: { id: reader.id } })
    const stale = await withdrawal(page, admin.id, 'story_visits')
    await withdraw.click()
    await page.getByRole('button', { name: '关闭共享并清除记录', exact: true }).click()
    await expect(sharing.getByRole('button', { pressed: true })).toHaveText('我已撤回共享')
    expect(await server_header()).toEqual({ total: '浏览量7', visitor: null, time: null })
    expect(await stats(page)).toMatchObject({ total: 7, latest_user: null })
    expect(await stats(other)).toMatchObject({ total: 7, sharing: true, latest_user: null })
    await share(page, admin.id, 'visits', true)
    expect(await stats(other)).toMatchObject({ sharing: true, latest_user: null })

    const conflict = await page.request.post('/api/trpc/policies.withdraw', { data: stale })
    expect(conflict.status()).toBe(409)
    // The isolated database clock can step backwards during a VM time sync.
    const audit = await mutate(page, 'admin.actions.list', { action: 'legal.respond', to: new Date(Date.now() + 60000).toISOString() })
    const attempts = audit.items.sort((a: { id: string }, b: { id: string }) => Number(b.id) - Number(a.id))
    expect(attempts[0]).toMatchObject({ status: 'failed', result_code: 'conflict', identification: 'not_required', purpose: null })
    expect(attempts[1]).toMatchObject({ status: 'succeeded', action: 'legal.respond' })
    expect(attempts[2]).toMatchObject({ status: 'succeeded', action: 'legal.respond' })
    expect(await stats(other)).toMatchObject({ sharing: true, latest_user: null })

    await mutate(page, 'admin.setPermissions', { id: reader.id, permissions: [{ field: 'admin_access', level: 'readonly' }] })
    try {
      const sessions = await other.request.get('/api/trpc/profile.getSessions', { params: { input: JSON.stringify({ operate_for: admin.id }) } })
      expect(sessions.status()).toBe(403)
      const list = await query(other, 'admin.listUsers', { page: 1, page_size: 10, filter: `id = ${admin.id}` })
      expect(list.users[0]).toMatchObject({ is_online: null, last_online_at: null })
      expect(list.users[0]).not.toHaveProperty('last_login_at')
      const managed = await query(page, 'profile.getSessions', { operate_for: reader.id })
      expect(managed.records[0].device).toBeTruthy()
      expect(managed.records[0]).not.toHaveProperty('device_id')
      expect(managed.records[0]).not.toHaveProperty('user_agent')
      const first = Promise.withResolvers<void>()
      let reads = 0
      await page.route('**/api/trpc/**profile.getSessions**', async (route) => {
        if (++ reads === 1)
          await first.promise
        await route.continue()
      })
      await page.setViewportSize({ width: 360, height: 800 })
      await page.goto(`/u/${reader.id}`)
      await ready(page)
      const title = page.getByRole('heading', { name: '登录记录' })
      const section = page.locator('section').filter({ has: title })
      const load = section.getByRole('button', { name: '管理登录设备（受审计）' })
      const refresh = section.getByRole('button', { name: '刷新（受审计）', exact: true })
      await expect(title).toBeVisible()
      await expect(load).toBeVisible()
      await expect(refresh).toHaveCount(0)
      expect(reads).toBe(0)
      const center = await load.evaluate(el => el.getBoundingClientRect().left + el.getBoundingClientRect().width / 2)
      expect(Math.abs(center - 180)).toBeLessThan(2)
      try {
        await load.click()
        await expect(load).toBeDisabled()
        await expect(load).toHaveAttribute('aria-busy', 'true')
      }
      finally {
        first.resolve()
      }
      await expect(refresh).toBeVisible()
      await expect(section.getByText(/IP：/).first()).toBeVisible()
      for (const width of [360, 1280]) {
        await page.setViewportSize({ width, height: 800 })
        await expect.poll(() => refresh.evaluate((el) => {
          const button = el.getBoundingClientRect()
          const parent = el.closest('section')!
          const heading = parent.querySelector('h2')!.getBoundingClientRect()
          return button.top < heading.bottom && button.bottom > heading.top && Math.abs(button.right - parent.getBoundingClientRect().right) < 2
        })).toBe(true)
      }
      await section.getByText('已失效', { exact: true }).click()
      expect(reads).toBe(1)
      await refresh.click()
      await expect(refresh).toBeEnabled()
      expect(reads).toBe(2)
      await section.getByRole('button', { name: '收起', exact: true }).click()
      await expect(load).toBeVisible()
      await expect(section.getByText(/IP：/)).toHaveCount(0)
      await load.click()
      await expect(section.getByText(/IP：/).first()).toBeVisible()
      expect(reads).toBe(3)
    }
    finally {
      await mutate(page, 'admin.setPermissions', { id: reader.id, permissions: reader.permissions })
    }
  }
  finally {
    await context.close()
  }
})
