import { build } from 'esbuild'
import { describe, expect, it } from 'vitest'
import { load_settings } from '../../config/lib/loader'
import { settings_schema } from '../../config/lib/schema'
import { settings } from './settings'

describe('application settings', () => {
  it('matches the validated YAML source', () => {
    expect(load_settings()).toEqual(settings)
  })

  it('keeps kind limits independent and rejects values above storage boundaries', () => {
    const { kinds, attachment } = settings.app.content
    expect(kinds.story.sourceMaxBytes).toBe(1048576)
    expect(kinds.legal.sourceMaxLength).toBe(120000)
    expect(attachment.pathMaxBytes).toBe(255)
    const invalid = structuredClone(settings)
    invalid.app.content.kinds.legal.sourceMaxLength = 98
    expect(settings_schema.safeParse(invalid).success).toBe(false)
    invalid.app.content.kinds.legal.sourceMaxLength = 99
    expect(settings_schema.safeParse(invalid).success).toBe(true)
    invalid.app.content.kinds.legal.titleMaxLength = 121
    expect(settings_schema.safeParse(invalid).success).toBe(false)
  })

  it('rejects unknown fields, invalid values and broken relationships', () => {
    expect(settings_schema.safeParse({ ... settings, secret: 'unexpected' }).success).toBe(false)
    const invalid = structuredClone(settings)
    expect(settings_schema.safeParse({ ... invalid, integrations: { ... invalid.integrations, mqtt: { ... invalid.integrations.mqtt, qos: 3 } } }).success).toBe(false)
    invalid.app.content.attachment.workspace.heartbeatSeconds = invalid.app.content.attachment.workspace.leaseSeconds
    expect(settings_schema.safeParse(invalid).success).toBe(false)
    expect(settings_schema.safeParse({ ... settings, app: { ... settings.app, api: { base: `\${SECRET}` } } }).success).toBe(false)
  })

  it('bundles shared settings for browsers without server configuration or parsers', async () => {
    const result = await build({ entryPoints: ['server/shared/settings.ts'], bundle: true, platform: 'browser', outdir: 'unused', write: false, metafile: true })
    const inputs = Object.keys(result.metafile.inputs)
    expect(inputs).toContain('server/shared/settings.generated.ts')
    expect(inputs).not.toContain('config/lib/loader.ts')
    expect(inputs).not.toContain('config/lib/schema.ts')
    expect(inputs.some(path => path.includes('/yaml/') || path.includes('/dotenv/'))).toBe(false)
    expect(result.outputFiles.every(file => ! file.text.includes('MYSQL_PASSWORD'))).toBe(true)
  })
})
