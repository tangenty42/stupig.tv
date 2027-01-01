import { isLegalTag } from '@stupig/stml'
import { requiresLegalVersion } from '@stupig/stml/id-references'
import { expect, it } from 'vitest'
import { content_kinds } from './kinds'

it.each([
  ['story', true, 'direct', false],
  ['legal', false, 'versioned', true],
] as const)('applies %s editing and attachment rules before permission checks', (kind, privateContent, attachments, fixed) => {
  expect(content_kinds[kind]).toMatchObject({ privateContent, carousel: privateContent, attachments })
  expect(requiresLegalVersion(kind)).toBe(fixed)
})

it('restricts legal cards and private markup', () => {
  expect(isLegalTag('link-card')).toBe(true)
  expect(isLegalTag('content-card')).toBe(true)
  for (const tag of ['good', 'carousel'])
    expect(isLegalTag(tag)).toBe(false)
})
