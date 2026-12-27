import type { ContentStorySummary } from '@shared/types/content'
import type { ContentDraftSummary } from '@shared/types/content-draft'
import type { EntryLabel } from '~/features/content/entry-labels'
import { story_pinned } from '@shared/types/content'
import { isRetiredArchiveLabel } from '@stupig/stml/labels'
import { format_event_range } from './event'

export function story_card_summary(story: Pick<ContentStorySummary, 'title' | 'desc' | 'labels' | 'event_dates' | 'event_precision' | 'visit_total'>, timezone: string, active?: ReadonlySet<string>) {
  return {
    title: story.title, desc: story.desc, labels: story_card_labels(story.labels, active),
    date: story.event_dates.length ? format_event_range(story.event_precision, story.event_dates, timezone) : '',
    views: story.visit_total,
  }
}

export function draft_label(draft: ContentDraftSummary) {
  return draft.story_id === null ? '未发布' : '修改草稿'
}

export function visible_story_labels(labels: string[]) {
  return labels.filter(label => ! isRetiredArchiveLabel(label))
}

function story_label(text: string, active?: ReadonlySet<string>): EntryLabel {
  return { text, type: 'info', outlined: ! active?.has(text) }
}

export function story_labels(labels: string[], active?: ReadonlySet<string>): EntryLabel[] {
  return visible_story_labels(labels).map(text => story_label(text, active))
}

export function story_card_labels(labels: string[], active?: ReadonlySet<string>): EntryLabel[] {
  const result = story_labels(labels, active)
  if (story_pinned(labels))
    result.unshift({ text: '置顶', type: 'info', icon: 'lucide:pin' })
  return result
}

export function story_draft_labels(draft: ContentDraftSummary, active?: ReadonlySet<string>): EntryLabel[] {
  return [story_label(draft_label(draft), active)]
}

export function story_rating_icon(rank: number) {
  return `stupig:ratings-${6 - rank}`
}

export const story_rating_colors = ['#d9d9d9', '#01eeb6', '#e8cf6b', '#00bf63', '#ff5757']
