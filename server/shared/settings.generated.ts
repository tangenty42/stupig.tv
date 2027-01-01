import type { Settings } from '../../config/lib/schema'

export const settings: Settings = {
  app: {
    api: {
      base: '/api',
    },
    auth: {
      jwt: {
        expiresInDays: 14,
        renewBeforeDays: 7,
      },
      session: {
        maxAgeDays: 14,
        maxTokenGenerations: 8,
      },
      cookie: {
        maxAgeDays: 14,
        tokenName: 'stupig_session',
        userName: 'login',
      },
      syncPollIntervalSeconds: 30,
    },
    actions: {
      policyVersion: 'v1',
      rules: {
        challenge: {
          aggregation: 'per_subject',
          actions: [
            'security.challenge',
          ],
          subjects: [
            'device',
          ],
          windowSeconds: 600,
          limit: 30,
        },
        login: {
          aggregation: 'per_subject',
          actions: [
            'auth.login.password',
            'auth.login.phone',
          ],
          subjects: [
            'device',
            'thirdsword_identity',
          ],
          windowSeconds: 600,
          limit: 10,
        },
        register: {
          aggregation: 'per_subject',
          actions: [
            'auth.register',
          ],
          subjects: [
            'device',
            'thirdsword_identity',
          ],
          windowSeconds: 600,
          limit: 5,
        },
        sms: {
          aggregation: 'union',
          actions: [
            'sms.send',
          ],
          subjects: [
            'phone',
            'device',
            'thirdsword_identity',
          ],
          calendar: 'utc_day',
          cooldownAfterSend: [
            {
              through: 6,
              seconds: 60,
            },
            {
              through: 9,
              seconds: 1800,
            },
            {
              through: 10,
              until: 'next_utc_day',
            },
          ],
        },
      },
    },
    otp: {
      expiresMinutes: 10,
    },
    identity: {
      cookieName: 'stupig_identity',
      cookieMaxAgeDays: 30,
    },
    client: {
      colorMode: {
        fallback: 'dark',
        cookieName: 'stupig_color_mode',
      },
      timezone: {
        cookieName: 'stupig_timezone',
      },
      sync: {
        broadcastChannelName: 'stupig_sync_events',
        clientIdStorageKey: 'stupig_sync_client_id',
        eventDeduplicationLimit: 256,
        resourceGatherDelayMs: 200,
        reconnectDelayMs: 1000,
        reconnectMaxDelayMs: 30000,
        reconnectNoticeDelayMs: 5000,
        connectTimeoutMs: 30000,
      },
    },
    online: {
      timeoutSeconds: 16,
      pingIdleIntervalSeconds: 4,
      pollIntervalSeconds: 4,
    },
    admin: {
      pollIntervalSeconds: 2,
      statusPollIntervalSeconds: 5,
    },
    avatar: {
      maxSizeMb: 1,
    },
    content: {
      kinds: {
        story: {
          titleMaxLength: 60,
          labelMaxBytes: 255,
          descMaxBytes: 500,
          coverMaxBytes: 255,
          sourceMaxBytes: 1048576,
          visitorPollIntervalSeconds: 10,
        },
        legal: {
          titleMaxLength: 120,
          summaryMaxLength: 2000,
          sourceMaxLength: 120000,
          changeSummaryMaxLength: 1000,
          scope: {
            audienceMaxLength: 400,
            fieldsMaxLength: 800,
            purposeMaxLength: 800,
            retentionMaxLength: 400,
          },
        },
      },
      draft: {
        saveThrottleMs: 1000,
        keepaliveIntervalMs: 10000,
        requestTimeoutMs: 5000,
        leaseMarginMs: 3000,
        notificationCredentialSeconds: 30,
      },
      attachment: {
        pathMaxBytes: 255,
        suffixSeparator: '_',
        workspace: {
          batchLimit: 500,
          suffixAttempts: 10000,
          receiptHours: 24,
          sessionHours: 24,
          leaseSeconds: 120,
          heartbeatSeconds: 30,
          parallelUploads: 3,
        },
        upload: {
          requestTimeoutSeconds: 120,
          handleStorageName: 'stupig_content_upload_handles',
          partSizeMb: 8,
          signBatchSize: 20,
          urlTtlSeconds: 900,
          maxSizeMb: 20480,
        },
        download: {
          urlTtlSeconds: 300,
        },
        read: {
          urlTtlSeconds: 3600,
        },
        redact: {
          maxDimension: 8192,
        },
        imageEditor: {
          maxPixels: 24000000,
          maxActions: 200,
          maxStrokePoints: 100000,
        },
        image: {
          lqipMaxBytes: 8192,
          uploadMaxBytes: 20971520,
          uploadMaxDimension: 8192,
          uploadMaxPixels: 24000000,
        },
      },
    },
  },
  integrations: {
    mqtt: {
      qos: 1,
      topicPrefix: 'stupig/sync',
      privateTopicPrefix: 'stupig/draft-sync',
      clientIdPrefixServer: 'server',
      clientIdPrefixWeb: 'web',
      publishQueueSize: 100,
    },
  },
}
