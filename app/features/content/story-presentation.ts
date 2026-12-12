import { isRetiredArchiveLabel } from '@stupig/stml/labels'

export function visible_story_labels(labels: string[]) {
  return labels.filter(label => ! isRetiredArchiveLabel(label))
}

export function story_rating_icon(rank: number) {
  return `stupig:ratings-${6 - rank}`
}

export const story_rating_colors = ['#d9d9d9', '#01eeb6', '#e8cf6b', '#00bf63', '#ff5757']
