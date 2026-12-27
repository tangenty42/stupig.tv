import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verify_public } from './verify-public'

const targets = { site: 'https://site.example', public_ws: 'wss://mqtt.example/mqtt', draft_ws: 'wss://mqtt.example/mqtt-drafts' }
let broken = ''
const sent: number[] = []
class BrokerSocket extends EventTarget {
  binaryType = ''
  constructor(private url: string) {
    super()
    queueMicrotask(() => this.dispatchEvent(new Event(broken === 'upgrade' && url === targets.draft_ws ? 'error' : 'open')))
  }

  close() {}
  send(value: Buffer) {
    sent.push(value[0] >> 4)
    if (value[0] >> 4 === 1) {
      this.reply([0x20, 2, 0, this.url === targets.draft_ws && broken !== 'anonymous-route' ? 5 : 0])
    }
    else {
      const topic = value.subarray(6, - 1).toString()
      if (topic.includes('draft-sync') && broken.startsWith('disconnect')) {
        if (broken === 'disconnect-timeout')
          return
        const event = new Event('close')
        Object.assign(event, { code: broken === 'disconnect-reset' ? 1006 : 1000, wasClean: broken !== 'disconnect-reset' })
        queueMicrotask(() => this.dispatchEvent(event))
        return
      }
      if (broken === 'disconnect-outage' && sent.length > 4) {
        this.dispatchEvent(new Event('error'))
        return
      }
      if (broken === 'mismatched-ack') {
        this.reply([0x90, 3, 0, 2, 0])
        return
      }
      this.reply([0x90, 3, 0, 1, topic.includes('draft-sync') && broken !== 'private-allowed' ? 0x80 : 0])
    }
  }

  reply(bytes: number[]) {
    queueMicrotask(() => {
      const event = new Event('message')
      Object.defineProperty(event, 'data', { value: Uint8Array.from(bytes).buffer })
      this.dispatchEvent(event)
    })
  }
}

beforeEach(() => {
  broken = ''
  sent.length = 0
  vi.stubGlobal('WebSocket', BrokerSocket)
  vi.stubGlobal('fetch', vi.fn(async (url: URL) => url.pathname === '/api/hooks/healthz' ? Response.json({ status: 'ok' }) : new Response('home')))
})
afterEach(() => vi.unstubAllGlobals())

describe('public production acceptance', () => {
  it('checks HTTP and both MQTT listeners without publishing business events', async () => {
    await verify_public(targets)
    expect(sent.filter(type => type === 1)).toHaveLength(4)
    expect(sent).not.toContain(3)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('requires a fresh successful control subscription before accepting a repeatable broker disconnect', async () => {
    broken = 'disconnect-policy'
    await verify_public(targets)
    expect(sent.filter(type => type === 8)).toHaveLength(4)
    expect(sent).not.toContain(3)
  })

  it('does not mistake a silent private subscription for a denial', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      broken = 'disconnect-timeout'
      const result = expect(verify_public(targets)).rejects.toThrow(/MQTT acceptance/)
      await vi.advanceTimersByTimeAsync(11000)
      await result
    }
    finally {
      vi.useRealTimers()
    }
  })

  it.each(['upgrade', 'anonymous-route', 'private-allowed', 'disconnect-reset', 'disconnect-outage', 'mismatched-ack'])('rejects a healthy app with broken WSS security: %s', async (failure) => {
    broken = failure
    await expect(verify_public(targets)).rejects.toThrow(/MQTT acceptance/)
  })

  it('rejects a failing public application before opening MQTT connections', async () => {
    vi.stubGlobal('fetch', async () => new Response('unavailable', { status: 503 }))
    await expect(verify_public(targets)).rejects.toThrow(/HTTP acceptance/)
    expect(sent).toHaveLength(0)
  })
})
