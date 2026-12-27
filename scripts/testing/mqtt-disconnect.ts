import type { MqttClient } from 'mqtt'

/** EMQX is configured to disconnect a denied client. Acknowledgement, timeout or a transport error fails the check. */
export function expect_mqtt_disconnect(client: MqttClient, check: { operation: () => Promise<unknown> } | { expires_at: number }) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => fail(new Error('MQTT disconnect timed out')), 6000)
    function cleanup() {
      clearTimeout(timer)
      client.off('close', closed)
      client.off('error', fail)
    }
    function fail(error: Error) {
      cleanup()
      reject(error)
    }
    function closed() {
      cleanup()
      if ('expires_at' in check && Date.now() < check.expires_at * 1000)
        reject(new Error('MQTT client disconnected before credential expiry'))
      else
        resolve()
    }
    client.once('close', closed)
    client.once('error', fail)
    if ('operation' in check) {
      // mqtt.js rejects in-flight QoS 1 requests on disconnect. Still require the actual close.
      void Promise.resolve().then(check.operation).then(
        () => fail(new Error('Broker acknowledged a forbidden MQTT operation')),
        (error: unknown) => {
          if (error instanceof Error && 'code' in error && typeof error.code === 'string')
            fail(error)
        },
      )
    }
  })
}
