<template>
  <section class="space-y-6">
    <MyContentEntryToolbar label="协议操作" back-to="/legal" back-label="返回协议列表">
      <MyAdminUpdateFrequency :poll-seconds="policy_poll_seconds" :updated-at="updatedAt" />
    </MyContentEntryToolbar>
    <MyLoadingRegion :active="loading" label="正在加载协议">
      <p v-if="missing" class="py-8 text-center text-muted-color" role="status">
        暂无可公开的版本
      </p>
      <MyLoadError v-else-if="failed" message="暂时无法加载协议" />
      <div v-else class="space-y-6">
        <section v-for="group in groups" :key="group.title" :aria-label="group.title" class="space-y-4">
          <h2 class="text-xl font-semibold">
            {{ group.title }}
          </h2>
          <MyContentEntryWaterfall v-if="group.items.length" v-slot="{ items }" :items="group.items">
            <article v-for="card in items" :key="card.to ?? 'empty-body'" class="min-w-0 overflow-clip rounded-sm bg-[var(--content-card-surface)]">
              <slot v-if="card.managedVersion?.live" name="cover" :version="card.managedVersion" />
              <MyContentEntryCard
                class="!rounded-none" :to="card.to" :title="card.title || '—'" :desc="card.description" :date="card.date"
                :labels="card.labels" :secondary-labels="card.answers"
              />
            </article>
          </MyContentEntryWaterfall>
          <p v-else class="py-8 text-center text-sm text-muted-color">
            暂无历史版本~
          </p>
          <p v-if="group.active && management?.conflicted" role="alert">
            当前协议已更新，请进入编辑页核对并合并草稿。
          </p>
        </section>
      </div>
    </MyLoadingRegion>
  </section>
</template>

<script setup lang="ts">
import type { EntryLabel } from '~/features/content/entry-labels'
import { policy_poll_seconds } from '~/features/account/policies'
import { usePolicyCenter } from '~/features/account/policy-center'
import { policy_draft_labels, policy_version_labels } from '~/features/content/kinds/legal/policy-labels'

type Api = ReturnType<typeof useApi>
type ManagedVersion = Awaited<ReturnType<Api['manage_policies']['versions']['query']>>[number]
type Version = ManagedVersion | Awaited<ReturnType<Api['policies']['versions']['query']>>[number]
const props = defineProps<{
  entryKey: string
  versions?: Version[]
  management?: { identity: EntryLabel, labels: (version: ManagedVersion) => EntryLabel[], conflicted: boolean, scheduled?: ManagedVersion }
  loading: boolean
  failed: boolean
  missing?: boolean
  updatedAt?: Date
}>()
const time_context = useDisplayTimeContext()

const center = usePolicyCenter()
function version_card(row: Version | undefined, draft = false, historical = false) {
  const managedVersion = row && 'id' in row ? row : undefined
  const management = props.management
  const labels: EntryLabel[] = []
  if (management) {
    labels.push(management.identity)
    const placeholder = draft ? policy_draft_labels : policy_version_labels
    labels.push(... managedVersion ? management.labels(managedVersion) : placeholder())
  }
  else if (row && ! ('id' in row)) {
    labels.push(... policy_version_labels({ version: row.version, live: true, cancelled: false }, ! historical))
  }
  return {
    answers: row?.version && (! managedVersion || managedVersion.live) ? center?.labels(props.entryKey, row.version) : undefined,
    to: draft || row ? `/legal/${props.entryKey}/${draft ? 'edit' : row?.version}` : undefined,
    title: row?.title,
    description: row?.description,
    date: row?.effective_at ? `${managedVersion?.cancelled ? '原定 ' : ''}${relative_time_format(row.effective_at, time_context.value)} 生效` : '',
    labels,
    managedVersion,
  }
}

const groups = computed(() => {
  const rows = props.versions ?? []
  const current = rows.find(row => ! ('id' in row) || row.live)
  const active = [version_card(current)]
  if (props.management)
    active.push(version_card(rows.find(row => ! row.version), true))
  if (props.management?.scheduled)
    active.push(version_card(props.management.scheduled))
  const history = rows.filter(row => row !== current && row.version && (! ('id' in row) || row.live || row.cancelled))
  return [
    { title: props.management ? '正文和草稿' : '正文', active: true, items: active },
    { title: '历史版本', active: false, items: history.map(row => version_card(row, false, true)) },
  ]
})
</script>
