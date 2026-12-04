import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { load_dev_auth_config } from './auth-config'
import { run_dev_tunnel } from './frp'

const { spawn, spawnSync } = vi.hoisted(() => ({ spawn: vi.fn(), spawnSync: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn, spawnSync }))
vi.mock('node:fs', async import_original => ({ ... await import_original<typeof import('node:fs')>(), mkdirSync: vi.fn(), writeFileSync: vi.fn() }))
vi.mock('./auth-config', async (import_original) => {
  const actual = await import_original<typeof import('./auth-config')>()
  return { ... actual, load_dev_auth_config: () => actual.load_dev_auth_config({ APP_PORT: '3042', DEV_FRP_TOKEN: 'fixture-token' }) }
})
vi.mock('./auth-proxy', async import_original => ({ ... await import_original<typeof import('./auth-proxy')>(), read_dev_auth_ca: vi.fn() }))

afterEach(() => {
  vi.resetAllMocks()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('reports remote conflicts from frpc output while the client is running', async () => {
  const config = load_dev_auth_config()
  const { name, remotePort } = config.frp.proxy
  const server = `${config.frp.serverAddr}:${config.frp.serverPort}`
  const client = Object.assign(new EventEmitter(), { kill: vi.fn(), stdout: new PassThrough(), stderr: new PassThrough() })
  spawn.mockReturnValue(client)
  spawnSync.mockReturnValue({ status: 0, stdout: '0.71.0\n' })
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404, headers: { 'X-Dev-Auth-Proxy': '2' } })))
  const diagnostics = vi.spyOn(console, 'error').mockImplementation(() => {})
  const stop = await run_dev_tunnel()
  try {
    const prefix = `2026-12-04 12:00:00.000 [W] [client/control.go:158] [run-id] [${name}] start error: `
    client.stdout.write(`${prefix}port already`)
    expect(diagnostics).not.toHaveBeenCalled()
    client.stdout.write(' used\r\n')
    expect(diagnostics).toHaveBeenLastCalledWith(expect.stringContaining(`Remote TCP port ${remotePort} for tunnel "${name}" is already assigned on frps ${server}`))

    client.stderr.write(`${prefix}proxy [${name}] already exists\n`)
    expect(diagnostics).toHaveBeenLastCalledWith(expect.stringContaining(`Proxy name "${name}" is already registered on frps ${server}`))
    client.stderr.write(`${prefix}proxy name [${name}] is already in use\n`)
    expect(diagnostics).toHaveBeenLastCalledWith(expect.stringContaining(`Proxy name "${name}" is already registered on frps ${server}`))

    client.stdout.write(`${prefix}port unavailable\n`)
    expect(diagnostics).toHaveBeenLastCalledWith(expect.stringContaining(`Remote TCP port ${remotePort} for tunnel "${name}" could not be bound`))
    client.stdout.write(`${prefix}listen tcp 127.0.0.1:${remotePort}: bind: address already in use\n`)
    expect(diagnostics).toHaveBeenLastCalledWith(expect.stringContaining(`Remote TCP port ${remotePort} for tunnel "${name}" could not be bound`))

    client.stdout.write(`${prefix}new proxy [${name}] error\n`)
    expect(diagnostics).toHaveBeenLastCalledWith(expect.stringContaining(`Proxy "${name}" failed to start on frps ${server}; check the server logs`))
    client.stdout.write(`[other-proxy] start error: port already used\n[${name}] start proxy success\n`)
    expect(diagnostics).toHaveBeenCalledTimes(6)
    expect(client.kill).not.toHaveBeenCalled()
    expect(spawn.mock.calls.length).toBe(1)
  }
  finally {
    stop()
    client.stdout.end()
    client.stderr.end()
  }
})
