<template>
  <MyDialog v-model:visible="visible" fullscreen :header="header" :pending="pending" @after-hide="$emit('close')">
    <template #header>
      <div class="flex min-w-0 flex-1 items-center justify-between gap-2 pr-3">
        <h2 class="truncate text-lg font-semibold">
          {{ header }}
        </h2>
      </div>
    </template>
    <div class="flex justify-center border-b border-slate-200 py-2 dark:border-slate-700 lg:hidden">
      <SelectButton
        v-model="pane" size="small" aria-label="切换预览栏" :allow-empty="false"
        :options="[{ id: 'settings', label: '设置' }, ... columns]" option-label="label" option-value="id"
      />
    </div>
    <div class="grid min-h-0 flex-1 grid-cols-1 grid-rows-1 lg:grid-cols-[clamp(17rem,23vw,22rem)_minmax(0,1fr)_minmax(0,1fr)]">
      <aside
        class="min-h-0 min-w-0 space-y-5 overflow-y-auto overscroll-contain p-4 text-sm leading-6 lg:block lg:border-r lg:border-slate-200 dark:lg:border-slate-700"
        :class="{ hidden: pane !== 'settings' }"
      >
        <div v-if="preview.publication_hash" class="space-y-3">
          <slot />
        </div>
        <p v-else class="text-muted-color">
          当前已有排期，需等上一排期 OK 方可发布~
        </p>
        <fieldset v-if="kind !== 'document'" class="min-w-0 border-t border-slate-200 pt-4 dark:border-slate-700">
          <legend class="sr-only">
            场景模拟
          </legend>
          <div class="flex flex-wrap items-center gap-2">
            <h3 class="text-base font-semibold">
              场景模拟
            </h3>
            <Button class="ml-auto" label="重置模拟" text size="small" severity="secondary" @click="reset">
              <template #icon>
                <MyIcon name="lucide:rotate-ccw" />
              </template>
            </Button>
          </div>
          <div class="divide-y divide-slate-200 dark:divide-slate-700">
            <label class="flex items-center justify-between gap-2 py-3">
              曾回答旧版
              <ToggleSwitch v-model="answered" aria-label="曾回答旧版" />
            </label>
            <label v-if="answered && kind !== 'notice'" class="flex items-center justify-between gap-2 py-3">
              {{ negative_label }}
              <ToggleSwitch v-model="declined" :aria-label="negative_label" />
            </label>
          </div>
          <p v-if="answered && ! prior" class="text-xs leading-5 text-muted-color">
            这里假设用户已回答第 1 版，当前草稿作为第 2 版
          </p>
        </fieldset>
      </aside>
      <section
        v-for="column in columns" :key="column.id" :aria-label="column.label"
        class="min-h-0 min-w-0 flex-col bg-slate-50/60 lg:flex dark:bg-slate-950/50"
        :class="[pane === column.id ? 'flex' : 'hidden', { 'lg:border-r lg:border-slate-200 dark:lg:border-slate-700': column.id === 'old' }]"
      >
        <div class="flex items-center gap-2 px-4 py-3">
          <h3 class="font-semibold">
            {{ column.label }}
          </h3>
        </div>
        <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-5 [overflow-wrap:anywhere]">
          <div v-if="column.item && column.body" class="mx-auto max-w-3xl space-y-3">
            <template v-if="kind !== 'document'">
              <MyAccountPolicyBrief v-if="column.id === 'old'" :item="column.item" preview :question="! answered" pending>
                <MyContentEntryLabels v-if="answer" :labels="[recorded_answer_label(answer)]" />
              </MyAccountPolicyBrief>
              <div v-else-if="skip_reason" role="status" class="card px-5 py-10 text-center">
                <MyIcon name="lucide:bell-off" size="1.5rem" class="text-muted-color" />
                <p class="mt-2 text-sm text-muted-color">
                  {{ skip_reason }}
                </p>
              </div>
              <MyAccountPolicyBrief
                v-else :key="`${item.version}:${item.answered_version}`" :item="item" question
                preview @choose="simulate"
              />
            </template>
            <section class="min-w-0" :class="{ 'card p-5': kind !== 'document' }" aria-label="正文">
              <MyContentAttachmentPolicyBody :view="{ nodes: column.body.nodes }" :directory="column.body.directory" />
            </section>
          </div>
          <p v-else-if="! prior" class="py-12 text-center text-sm text-muted-color" :class="{ card: kind !== 'document' }">
            尚无生效版本
          </p>
          <MyLoadError v-else-if="failed" message="旧版加载失败">
            <Button label="重试" size="small" text @click="load_previous" />
          </MyLoadError>
          <MyLoading v-else active compact label="正在加载旧版" />
        </div>
      </section>
    </div>
  </MyDialog>
</template>

<script setup lang="ts">
import type { PolicyKind } from '@shared/policies'
import type { PolicyCardItem } from '~/features/account/policies'
import { policy_choice_state } from '@shared/policies'
import { choice_labels, recorded_answer_label } from '~/features/account/policy-center'

type AdminPolicies = ReturnType<typeof useApi>['manage_policies']
const props = defineProps<{
  publicationNote: string
  entryKey: string
  kind: PolicyKind
  preview: Awaited<ReturnType<AdminPolicies['preview']['mutate']>>
  versions: Awaited<ReturnType<AdminPolicies['versions']['query']>>
  mode?: 'renew' | 'keep' | 'document'
  when: Date | null
  pending: boolean
}>()
defineEmits<{ close: [] }>()
const visible = ref(true)
const pane = ref('new')
const header = '发布预览'
const { policies } = useApi()
type Published = Awaited<ReturnType<typeof policies.getPublic.query>>
const published = shallowRef<Published>()
const failed = ref(false)
const prior = computed(() => props.versions.find(v => v.live))
async function load_previous() {
  const version = prior.value?.version
  published.value = undefined
  failed.value = false
  if (! version)
    return
  try {
    const response = await policies.getPublic.query({ key: props.entryKey, version })
    if (version === prior.value?.version)
      published.value = response
  }
  catch {
    if (version === prior.value?.version)
      failed.value = true
  }
}
watch(() => prior.value?.version, load_previous, { immediate: true })
const renew = computed(() => props.mode !== 'keep')
const negative_label = computed(() => props.kind === 'sharing' ? '此前已关闭共享' : '上次选择不同意')
const answered = ref(false)
const declined = ref(false)
const toast = useMyToast()
function reset() {
  answered.value = !! prior.value
  declined.value = false
}
watch(() => props.preview, reset, { immediate: true })

const answer = computed<PolicyCardItem['answer']>(() => {
  if (! answered.value)
    return null
  if (props.kind === 'notice')
    return 'acknowledged'
  return declined.value ? 'declined' : 'accepted'
})
const state = computed(() => policy_choice_state(props.kind, answered.value && renew.value ? 2 : 1, {
  answered_epoch: answered.value ? 1 : null,
  answer: answer.value,
}))
const skip_reason = computed(() => {
  if (state.value.off)
    return '用户已关闭共享。即使共享范围更新，也不会再次询问是否开启共享。'
  if (! state.value.pending)
    return '本版沿用用户上次的回答。'
  return ''
})
const item = computed<PolicyCardItem>(() => {
  const { metadata } = props.preview
  const previous = answered.value && props.kind !== 'document' ? prior.value?.version ?? 1 : null
  return {
    key: props.entryKey,
    kind: props.kind,
    version: props.versions.reduce((n, v) => Math.max(n, v.version || 0), previous ?? 0) + 1,
    version_state: 'preview',
    effective_at: props.when?.toISOString() ?? null,
    answered_version: previous,
    answer: answer.value,
    paused: state.value.paused,
    title: metadata.title,
    description: metadata.description,
    summary: metadata.summary,
    scope: metadata.scope,
    changes: previous && props.publicationNote ? [props.publicationNote] : [],
  }
})
const columns = computed(() => {
  const old = published.value
  const snapshot: PolicyCardItem | undefined = old && {
    ... old,
    version_state: old.version === old.current ? 'current' : 'history',
    changes: [],
    answer: answer.value,
    answered_version: answered.value ? old.version : null,
    paused: false,
  }
  return [
    { id: 'old', label: '旧版', item: snapshot, body: old },
    { id: 'new', label: '新版', item: item.value, body: props.preview },
  ]
})
function simulate(yes: boolean) {
  const labels = choice_labels(item.value)
  toast.ok(`${yes ? labels.yes : labels.no}~`)
}
</script>
