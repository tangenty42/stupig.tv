import type { MqttClient } from 'mqtt'
import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { expect_mqtt_disconnect } from './mqtt-disconnect'

function client() {
  return new EventEmitter() as unknown as MqttClient
}

afterEach(() => {
  vi.useRealTimers()
})

it('requires an unacknowledged disconnect and releases the listeners', async () => {
  const peer = client()
  await expect_mqtt_disconnect(peer, { operation: async () => {
    peer.emit('close')
    throw new Error('Connection closed')
  } })
  expect(peer.listenerCount('close')).toBe(0)
  expect(peer.listenerCount('error')).toBe(0)
  await expect(expect_mqtt_disconnect(peer, { operation: async () => 'success' })).rejects.toThrow(/acknowledged/)
  expect(peer.listenerCount('close')).toBe(0)
})

it('fails the denial check on a connection reset or timeout', async () => {
  const peer = client()
  await expect(expect_mqtt_disconnect(peer, { operation: async () => {
    peer.emit('error', new Error('reset'))
    peer.emit('close')
  } })).rejects.toThrow(/reset/)
  vi.useFakeTimers()
  const result = expect(expect_mqtt_disconnect(peer, { operation: () => new Promise(() => {}) })).rejects.toThrow(/timed out/)
  await vi.advanceTimersByTimeAsync(6100)
  await result
  expect(peer.listenerCount('close')).toBe(0)
})

it('requires the credential to have expired when the broker closes the socket', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(100_000)
  const peer = client()
  const early = expect_mqtt_disconnect(peer, { expires_at: 104 })
  peer.emit('close')
  await expect(early).rejects.toThrow(/before credential expiry/)
  const expired = expect_mqtt_disconnect(peer, { expires_at: 104 })
  vi.setSystemTime(104_000)
  peer.emit('close')
  await expired
})
