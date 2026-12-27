import { expect, it } from 'vitest'
import { attachment_owned_object_keys } from './attachment-objects'

it('collects the archive, display and fallback objects once each', () => {
  const row = { object_key: 'webp', original_key: 'archive', display_key: 'webp', fallback_key: 'jpeg' }
  expect(attachment_owned_object_keys(row)).toEqual(['webp', 'archive', 'jpeg'])
  expect(attachment_owned_object_keys({ object_key: 'ordinary' })).toEqual(['ordinary'])
  expect(attachment_owned_object_keys({ object_key: null })).toEqual([])
})
