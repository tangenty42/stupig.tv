import { describe, expect, it } from 'vitest'
import { content_reference_key, format_attachment_ref, format_story_ref, parse_content_ref } from './content-reference'

describe('stored reference identities', () => {
  it.each([
    ['att://图片/a.png', { kind: 'attachment', path: '图片/a.png' }],
    ['att://%E5%9B%BE%E7%89%87/a.png', { kind: 'attachment', path: '图片/a.png' }],
    ['att://cards/', { kind: 'attachment', path: 'cards' }],
    ['story://其他档案', { kind: 'story', title: '其他档案' }],
    ['ATT://Docs/A.png?download=1#page2', { kind: 'attachment', path: 'Docs/A.png' }],
    ['Story://其他档案?view=card#section', { kind: 'story', title: '其他档案' }],
    ['@其他档案', null],
    ['图片/a.png', null],
  ])('parses %s without treating a path segment as a host', (destination, expected) => {
    expect(parse_content_ref(destination)).toEqual(expected)
  })
  it.each(['att:///a', 'att://a//b', 'att://', 'att://a//', 'att://a%20b', 'att://a%ZZ', 'att://a%3Fb', 'story://a/b', 'story://', '#a', 'https://example.test', 'mailto:a@b', '/absolute'])('rejects invalid or unrelated destinations: %s', (destination) => {
    expect(parse_content_ref(destination)).toBeNull()
  })

  it('formats names for the attachment and story journals', () => {
    expect(format_attachment_ref('cards/')).toBe('att://cards')
    expect(format_story_ref('其他档案')).toBe('story://其他档案')
  })

  it('normalizes only target identity, preserving path and private suffix distinctions', () => {
    expect(content_reference_key('ATT://Docs/E%CC%81.PNG?x=1#p')).toBe('att://docs/é.png')
    expect(content_reference_key('story://É?x=1')).toBe('story://é')
    expect(content_reference_key('att://A.png.good')).not.toBe(content_reference_key('att://A.png'))
    expect(content_reference_key('att://docs/a.png')).not.toBe(content_reference_key('att://a.png'))
    expect(content_reference_key('https://example.test')).toBeNull()
  })
})
