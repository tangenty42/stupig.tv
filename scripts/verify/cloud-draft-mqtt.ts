import type { AuthUser } from '@server/types/auth'
import type { MqttClient } from 'mqtt'
import type { RowDataPacket } from 'mysql2/promise'
import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { runtime_config } from '@config/loader'
import { db } from '@server/lib/db'
import { draft_channel } from '@server/lib/sync-channel'
import { authenticate_draft_sync, draft_sync_credentials } from '@server/services/content/drafts/draft-sync.service'
import { content_kinds } from '@shared/content/kinds'
import { settings } from '@shared/settings'
import { connectAsync } from 'mqtt'
import { start_cloud_draft_broker } from '../testing/cloud-draft-broker'
import { expect_mqtt_disconnect } from '../testing/mqtt-disconnect'

/** Uses the caller's already isolated QA database, never production credentials. */
export async function verify_draft_mqtt(actor: AuthUser) {
  const publisher = { username: 'qa-publisher', password: randomBytes(32).toString('hex') }
  const broker = await start_cloud_draft_broker(`.dev/draft-mqtt-${randomBytes(8).toString('hex')}`, publisher, authenticate_draft_sync)
  const clients: MqttClient[] = []
  async function connect(url: string, credentials = {}) {
    const client = await connectAsync(url, { ... credentials, connectTimeout: 5000, reconnectPeriod: 0, clean: true }, false)
    client.on('error', () => {})
    clients.push(client)
    return client
  }
  let previous: RowDataPacket | undefined
  try {
    const public_client = await connect(broker.public_url)
    console.log('cloud-draft MQTT QA: public listener connected')
    await expect_mqtt_disconnect(public_client, {
      operation: () => public_client.subscribeAsync(`${settings.integrations.mqtt.privateTopicPrefix}/#`),
    })
    const control = await connect(broker.public_url)
    const probe = await control.subscribeAsync(`${settings.integrations.mqtt.topicPrefix}/__release_probe`)
    assert.equal(probe[0]!.qos, 0)
    console.log('cloud-draft MQTT QA: anonymous private-topic subscription rejected')
    await assert.rejects(connect(broker.private_url), { code: 5 })
    const credential = await draft_sync_credentials(actor)
    await assert.rejects(connect(broker.private_url, { ... credential, password: `${credential.password}x` }), { code: 5 })
    const subscriber = await connect(broker.private_url, credential)
    console.log('cloud-draft MQTT QA: signed private connection accepted')
    const prefix = settings.integrations.mqtt.privateTopicPrefix
    const topic = `${prefix}/${draft_channel('story')}`
    const grants = await subscriber.subscribeAsync(topic, { qos: 1 })
    assert.equal(grants[0]!.qos, 1)
    const sent = randomBytes(8).toString('hex')
    const received = new Promise<string>((accept, reject) => {
      const timer = setTimeout(() => reject(new Error('Private MQTT event was not received')), 5000)
      subscriber.once('message', (_topic, body) => {
        clearTimeout(timer)
        accept(body.toString())
      })
    })
    const server = await connect(`mqtt://127.0.0.1:${broker.tcp_port}`, publisher)
    await server.publishAsync(topic, sent, { qos: 1 })
    assert.equal(await received, sent)
    await expect_mqtt_disconnect(subscriber, {
      operation: () => subscriber.publishAsync(topic, 'must-not-publish', { qos: 1 }),
    })
    const payload = JSON.parse(Buffer.from(credential.password.split('.')[0]!, 'base64url').toString())
    payload.expires_at = Math.floor(Date.now() / 1000) + 4
    const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url')
    const signature = createHmac('sha256', runtime_config().app.auth.jwt.secret).update(`draft-mqtt:v1:${encoded}`).digest('hex')
    const expiring = await connect(broker.private_url, { username: credential.username, password: `${encoded}.${signature}` })
    await expect_mqtt_disconnect(expiring, { expires_at: payload.expires_at })
    const [[permissions]] = await db.execute<RowDataPacket[]>('SELECT is_admin, permissions FROM users WHERE id=?', [actor.id])
    assert(permissions)
    previous = permissions
    for (const kind of ['story', 'legal'] as const) {
      const grants = JSON.stringify([{ field: content_kinds[kind].access, level: 'full' }])
      await db.execute('UPDATE users SET is_admin=0, permissions=CAST(? AS JSON) WHERE id=?', [grants, actor.id])
      const scoped = await draft_sync_credentials(actor)
      const client = await connect(broker.private_url, scoped)
      for (const resource of [draft_channel(kind), draft_channel(kind, '7')]) {
        const allowed = await client.subscribeAsync(`${prefix}/${resource}`, { qos: 1 })
        assert.equal(allowed[0]!.qos, 1)
      }
      const other = kind === 'legal' ? 'story' : 'legal'
      await expect_mqtt_disconnect(client, { operation: () => client.subscribeAsync(`${prefix}/${draft_channel(other, '7')}`) })
      const wildcard = await connect(broker.private_url, scoped)
      await expect_mqtt_disconnect(wildcard, { operation: () => wildcard.subscribeAsync(`${prefix}/#`) })
    }
    await db.execute('UPDATE users SET is_admin = 0, permissions = JSON_ARRAY() WHERE id = ?', [actor.id])
    await assert.rejects(connect(broker.private_url, credential), { code: 5 })
    console.log('cloud-draft MQTT QA passed: anonymous rejection, isolated story and policy subscriptions, QoS 1 delivery, publish denial, expiry and permission revocation')
  }
  finally {
    try {
      if (previous) {
        const permissions = typeof previous.permissions === 'string' ? previous.permissions : JSON.stringify(previous.permissions)
        await db.execute('UPDATE users SET is_admin=?, permissions=CAST(? AS JSON) WHERE id=?', [previous.is_admin, permissions, actor.id])
      }
    }
    finally {
      try {
        for (const client of clients) client.end(true)
      }
      finally {
        await broker.stop()
      }
    }
  }
}
