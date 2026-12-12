import { expect } from '@playwright/test'
import { create_story, login, logout, test } from '../support/e2e-browser'

test('anonymous reloads count once and visitor failures leave the story readable', async ({ page }) => {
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
  const total = page.locator('.story-visitors p')
  await page.goto(`/content/${id}`)
  await expect(total).toHaveText('访客数1')
  await page.reload()
  await expect(total).toHaveText('访客数1')
  await page.context().addCookies([legacy])
  await page.reload()
  await expect(total).toHaveText('访客数2')
  expect((await device())?.value.split('.')[1]).not.toBe(uuid)
  await page.route('**/*recordStoryVisit*', route => route.abort())
  const failed = page.waitForEvent('requestfailed', request => request.url().includes('recordStoryVisit'))
  await page.reload()
  await failed
  await expect(page.locator('.story-body')).toContainText('Independent story body')
})
