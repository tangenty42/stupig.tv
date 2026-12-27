<template>
  <div ref="root" class="overflow-clip text-sm" :style="{ height: bar_height }">
    <div v-if="failed || error" role="alert" class="pt-2 text-muted-color">
      回答统计加载失败
      <button v-if="error" class="link" @click="load">
        重试
      </button>
    </div>
    <dl
      v-else-if="data && metrics.length" ref="bar" class="flex min-w-min origin-top-left text-[0.6875rem] font-medium leading-tight tabular-nums text-white"
      :style="{ transform: scale < 1 ? `scale(${scale})` : undefined }"
      :aria-label="`第 ${version} 版回答统计`"
      :title="`截至 ${datetime_format(data.at, time_context.timezone)} · 共 ${data.total} 人`"
    >
      <div
        v-for="m in metrics" :key="m.field" :class="m.color"
        class="flex min-w-min basis-0 flex-col items-center justify-center gap-0.5 whitespace-nowrap px-2 py-1.5"
        :style="{ flexGrow: data[m.field] }"
        :title="`${m.label} ${data[m.field]} 人 · ${(100 * data[m.field] / data.total).toFixed(1)}%`"
      >
        <dt>{{ m.label }}</dt>
        <dd class="text-[0.625rem]">
          {{ format_count(data[m.field], '人') }}
        </dd>
      </div>
    </dl>
  </div>
</template>

<script setup lang="ts">
import type { PolicyKind } from '@shared/policies'
import { decision_text } from '~/features/account/policy-center'

type AdminPolicies = ReturnType<typeof useApi>['manage_policies']
type Stats = Awaited<ReturnType<AdminPolicies['stats']['query']>>
const props = defineProps<{ entryKey: string, kind: PolicyKind, version: number, historical: boolean, current?: Stats, failed: boolean }>()
const { manage_policies: api } = useApi()
const root = useTemplateRef('root')
const bar = useTemplateRef('bar')
const available = ref(0)
const natural = shallowRef<DOMRectReadOnly>()
const scale = computed(() => available.value && natural.value?.width ? Math.min(1, available.value / natural.value.width) : 1)
const bar_height = computed(() => natural.value && scale.value < 1 ? `${natural.value.height * scale.value}px` : undefined)
// Measure the unscaled row so a wider card can return to full size.
useResizeObserver([root, bar], (entries) => {
  for (const entry of entries) {
    if (entry.target === root.value)
      available.value = entry.contentRect.width
    if (entry.target === bar.value)
      natural.value = entry.contentRect
  }
})
watch(bar, () => {
  natural.value = undefined
})
const time_context = useDisplayTimeContext()
const history = shallowRef<Stats>()
const error = ref(false)
const data = computed(() => props.historical ? history.value : props.current)
const fields = computed(() => [
  { field: 'confirmed', label: decision_text(props.kind, props.kind === 'notice' ? 'acknowledged' : 'accepted'), color: 'bg-emerald-700' },
  { field: 'renew', label: props.kind === 'sharing' ? '共享已暂停' : props.kind === 'notice' ? '待确认' : '待重新确认', color: 'bg-sky-700' },
  { field: 'unanswered', label: '从未回答', color: 'bg-slate-700' },
  { field: 'declined', label: decision_text(props.kind, 'declined'), color: 'bg-orange-700' },
  { field: 'withdrawn', label: decision_text(props.kind, 'withdrawn'), color: 'bg-rose-700' },
] as const)
const metrics = computed(() => fields.value.filter(m => (data.value?.[m.field] ?? 0) > 0))

async function load() {
  error.value = false
  try {
    history.value = await api.stats.query({ key: props.entryKey, version: props.version })
  }
  catch {
    error.value = true
  }
}
let observer: IntersectionObserver | undefined
onMounted(() => {
  if (! props.historical || ! root.value)
    return
  if (! window.IntersectionObserver)
    return void load()
  observer = new IntersectionObserver(([entry]) => {
    if (entry?.isIntersecting) {
      observer?.disconnect()
      void load()
    }
  })
  observer.observe(root.value)
})
onUnmounted(() => observer?.disconnect())
</script>
