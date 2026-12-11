import type { ResultSetHeader } from 'mysql2/promise'
import { randomInt, randomUUID } from 'node:crypto'
import { expect } from '@playwright/test'
import mysql from 'mysql2/promise'
import { login, ready, test } from '../support/e2e-browser'

test('a non-admin with a stored legacy full grant cannot enter the console or read its data', async ({ page }) => {
  const database = process.env.MYSQL_DATABASE ?? ''
  const host = process.env.MYSQL_HOST
  expect(database).toMatch(/^stupig_e2e_[a-f\d]{32}$/)
  expect(['127.0.0.1', 'localhost']).toContain(host)
  const username = `legacy-${randomUUID().slice(0, 8)}`
  const phone = `100${randomInt(10_000_000, 100_000_000)}`
  const connection = await mysql.createConnection({ host, port: Number(process.env.MYSQL_PORT), user: process.env.MYSQL_USER,
    password: process.env.MYSQL_PASSWORD, database })
  try {
    // Populate the historical JSON directly because the current grant API rejects it.
    const [inserted] = await connection.execute<ResultSetHeader>(`INSERT INTO users (username, phone, password_hash, permissions)
      SELECT ?, ?, password_hash, CAST(? AS JSON) FROM users WHERE username = 'user' AND is_admin = 0`, [
      username, phone, JSON.stringify([{ field: 'admin_access', level: 'full' }]),
    ])
    expect(inserted.affectedRows).toBe(1)

    await login(page, username)
    await page.goto('/admin')
    await ready(page)
    await expect(page).toHaveURL(new URL('/', page.url()).href)
    expect((await page.request.get('/api/trpc/admin.getStorageAuditFindings', { params: { input: '{}' } })).status()).toBe(403)
  }
  finally {
    await connection.execute('DELETE FROM users WHERE username = ? AND phone = ?', [username, phone]).finally(() => connection.end())
  }
})
