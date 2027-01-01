import { expect, it } from 'vitest'
import { policy_body_labels, policy_draft_labels, policy_version_labels } from './kinds/legal/policy-labels'
import { story_card_labels, story_labels } from './kinds/story/story-presentation'

it('keeps the pin separate from ordinary story labels and their filter state', () => {
  const labels = ['#置顶', '置顶', '其他']
  expect(story_card_labels(labels, new Set(['置顶']))).toEqual([
    { text: '置顶', type: 'info', icon: 'lucide:pin' },
    { text: '置顶', type: 'info', outlined: false },
    { text: '其他', type: 'info', outlined: true },
  ])
  expect(story_labels(labels).map(label => label.text)).toEqual(['置顶', '其他'])
})

it('keeps draft state and restoration attribution in display order', () => {
  expect(policy_draft_labels({ revision: 2, conflicted: true, restored: 1 }).map(label => label.text))
    .toEqual(['草稿', '待合并', '恢复 第 1 版'])
})

it('distinguishes current and scheduled policy versions from history and cancellations', () => {
  const v = { id: '42', version: 3, live: true, cancelled: false, confirmation_epoch: 2 }
  expect(policy_version_labels(v, true)).toEqual([{ text: '正文 第 3 版', type: 'info', outlined: false }])
  expect(policy_version_labels(v, false)[0]).toEqual({ text: '历史 第 3 版', type: 'raw', outlined: false })
  expect(policy_version_labels({ ... v, live: false, cancelled: true }, false)[0]).toEqual({ text: '已取消 第 3 版', type: 'raw', outlined: false })
  expect(policy_version_labels({ ... v, live: false }, false)[0]).toEqual({ text: '已排期 第 3 版', type: 'warning', outlined: false })
})

it('matches version cards and preserves restoration labels for managers', () => {
  const v = { key: 'privacy', kind: 'notice', version: 3, current: 3, state: 'live', restored: 1 } as const
  expect(policy_body_labels(v, false).map(l => l.text)).toEqual(['正文 第 3 版'])
  const historical = policy_body_labels({ ... v, current: 4 }, false)
  expect(historical.map(l => l.text)).toEqual(['历史 第 3 版'])
  expect(historical[0]).toMatchObject({ type: 'raw', outlined: false })
  expect(policy_body_labels(v, true).map(l => l.text)).toEqual(['告知 / privacy', '正文 第 3 版', '恢复 第 1 版'])
  const cancelled = policy_body_labels({ ... v, state: 'cancelled', current: 2 }, true)
  expect(cancelled.map(l => l.text)).toEqual(['告知 / privacy', '已取消 第 3 版', '恢复 第 1 版'])
  expect(cancelled[1]).toMatchObject({ type: 'raw', outlined: false })
  const scheduled = policy_body_labels({ ... v, state: 'scheduled', current: 2 }, true)
  expect(scheduled[1]).toEqual({ text: '已排期 第 3 版', type: 'warning', outlined: false })
})
