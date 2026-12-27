import type { PolicyDecision, PolicyKind } from '@shared/policies'
import type { InjectionKey } from 'vue'
import type { PolicyItem } from './policies'
import type { EntryLabel } from '~/features/content/entry-labels'
import { answer_names } from '@shared/policies'
import { useChoices } from './policies'

export function choice_labels(item: Pick<PolicyItem, 'kind' | 'paused'>) {
  if (item.kind === 'sharing')
    return { yes: '同意，开启共享', no: item.paused ? '不同意，不再共享' : '不同意，不开启共享' }
  if (item.kind === 'notice')
    return { yes: '我已知悉', no: '稍后查看' }
  return { yes: '同意本版', no: '不同意' }
}

export function answer_label(answer: PolicyDecision): EntryLabel {
  const style = {
    accepted: { type: 'success', icon: 'lucide:circle-check' },
    acknowledged: { type: 'success', icon: 'lucide:check-check' },
    declined: { type: 'error', icon: 'lucide:circle-x' },
    withdrawn: { type: 'raw', icon: 'lucide:undo' },
  } as const
  return { text: answer_names[answer], ... style[answer] }
}

export function recorded_answer_label(answer: PolicyDecision): EntryLabel {
  const label = answer_label(answer)
  return { ... label, text: `当时 ${label.text}`, outlined: true }
}

export function decision_text(kind: PolicyKind, answer: PolicyDecision) {
  if (kind === 'sharing') {
    if (answer === 'accepted')
      return '已开启共享'
    if (answer === 'withdrawn' || answer === 'declined')
      return `${answer_names[answer]}共享`
  }
  return answer_names[answer]
}

export function personal_label(item: Pick<PolicyItem, 'kind' | 'answer' | 'valid' | 'pending' | 'paused' | 'answered_version' | 'version'>): EntryLabel {
  const previous = item.answered_version
  if (item.pending) {
    const text = item.kind === 'notice' ? '待确认' : item.paused ? '共享已暂停，待重新确认' : previous ? '待重新确认' : '待回答'
    return { text, type: 'warning', icon: item.paused ? 'lucide:circle-pause' : 'lucide:clock' }
  }
  const inherited = item.valid && previous && previous < item.version ? `沿用第 ${previous} 版：` : ''
  if (! item.answer)
    return { text: '未回答', type: 'raw', icon: 'lucide:clock' }
  const label = answer_label(item.answer)
  const text = decision_text(item.kind, item.answer)
  return { ... label, text: `${inherited}我${text}` }
}

const centerKey: InjectionKey<ReturnType<typeof providePolicyCenter>> = Symbol('policy-center')

export function providePolicyCenter(entry?: string, edition?: string) {
  const choices = useChoices()
  const { user } = useAuth()
  const mine = computed(() => choices.data.value?.user_id === user.value?.id ? choices.data.value?.items : undefined)
  const current = computed(() => mine.value?.find(item => item.key === entry))
  type Decision = Awaited<ReturnType<typeof choices.policies.versionDecisions.query>>[number]
  type History = Map<string, { revision: string, records?: Map<number, Decision>, failed?: boolean }>
  const initial = useState<History | null>(`policy-history:${user.value?.id ?? 'guest'}:${entry ?? ''}`, () => null)
  const history = shallowReactive<History>(new Map(import.meta.client && useNuxtApp().isHydrating ? initial.value : null))
  onMounted(() => {
    initial.value = null
  })
  const retry = ref(0)
  watch(() => user.value?.id, () => history.clear(), { flush: 'sync' })
  function revision(item: PolicyItem) {
    return `${user.value?.id}:${item.id}:${item.previous}:${retry.value}`
  }
  function snapshot(item?: PolicyItem) {
    if (! item?.previous)
      return
    const state = history.get(item.key)
    return state?.revision === revision(item) ? state : undefined
  }
  const decisions = computed(() => snapshot(current.value)?.records)
  const failed = computed(() => !! snapshot(current.value)?.failed)

  async function loadHistory(item: PolicyItem) {
    if (! item.previous || snapshot(item))
      return
    const key = item.key
    const request = { revision: revision(item) }
    history.set(key, request)
    try {
      const rows = await choices.policies.versionDecisions.query({ key })
      if (history.get(key) === request)
        history.set(key, { ... request, records: new Map(rows.map(row => [row.version, row])) })
    }
    catch {
      if (history.get(key) === request)
        history.set(key, { ... request, failed: true })
    }
  }
  function loadEditionHistory() {
    const item = current.value
    if (item && (! edition || Number(edition) < item.version))
      return loadHistory(item)
  }
  if (import.meta.server) {
    useResponseHeader('Cache-Control').value = 'private, no-store'
    onServerPrefetch(async () => {
      await choices.ready
      await loadEditionHistory()
      initial.value = history
    })
  }
  else {
    watchEffect(() => {
      void loadEditionHistory()
    }, { flush: 'sync' })
  }

  // Concurrent SSR siblings must all wait for the same version records.
  const serverHistory = new Map<string, Promise<void>>()
  function trackCard(key: string, version: number) {
    const item = mine.value?.find(row => row.key === key)
    if (! item || version >= item.version)
      return
    if (import.meta.client)
      return loadHistory(item)
    if (! serverHistory.has(key))
      serverHistory.set(key, loadHistory(item))
    return serverHistory.get(key)
  }

  function labels(key: string, version: number | null): EntryLabel[] {
    const item = mine.value?.find(row => row.key === key)
    if (! version || ! item)
      return []
    if (version === item.version)
      return [personal_label(item)]
    const record = snapshot(item)?.records?.get(version)
    return record ? [recorded_answer_label(record.decision)] : []
  }
  function reload() {
    retry.value ++
  }
  const center = { choices, current, decisions, labels, trackCard, failed, retry: reload }
  provide(centerKey, center)
  return center
}

export function usePolicyCenter() {
  return inject(centerKey, null)
}
