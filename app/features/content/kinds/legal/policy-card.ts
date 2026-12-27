import type { PolicyCardEntry } from './policy-labels'
import { usePolicyCenter } from '~/features/account/policy-center'
import { policy_entry_labels } from './policy-labels'

type Summary = PolicyCardEntry & {
  title?: string | null
  description?: string | null
  effective_at?: string | null
}

export function usePolicyCardSummary(reference?: () => { key: string, version: number } | undefined) {
  const time = useDisplayTimeContext()
  const center = usePolicyCenter()
  if (center && reference) {
    const track = () => {
      const card = reference()
      if (card)
        return center.trackCard(card.key, card.version)
    }
    if (import.meta.server)
      onServerPrefetch(track)
    else
      watchEffect(track)
  }
  return (entry: Summary, full: boolean) => {
    const scheduled = full && entry.current !== false && entry.scheduled
    const date = scheduled || entry.effective_at
    return {
      title: entry.version && entry.title ? entry.title : '—',
      desc: entry.description,
      date: date ? `${relative_time_format(date, time.value)} ${scheduled ? '排期生效' : '生效'}` : '',
      labels: policy_entry_labels(entry, full),
      secondaryLabels: center?.labels(entry.key, entry.version),
    }
  }
}
