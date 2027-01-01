<template>
  <div :aria-busy="loading">
    <MyLoading :active="loading && ! data" label="正在加载草稿" />
    <template v-if="! loading || data">
      <MyContentListLoadError v-if="! loading && (error || ! data)" class="py-8" @retry="refresh" />
      <div v-if="data?.items.length || activeLabels.size" class="mb-4 flex flex-wrap items-center gap-1.5">
        <button
          v-for="label in labels" :key="label" type="button" class="rounded-full"
          :aria-pressed="activeLabels.has(label)" @click="toggle_label(label)"
        >
          <MyBadge type="info" :outlined="! activeLabels.has(label)" button>
            {{ label }}
          </MyBadge>
        </button>
        <button v-if="activeLabels.size" type="button" class="rounded-full" @click="activeLabels = new Set()">
          <MyBadge button>
            清除
          </MyBadge>
        </button>
      </div>
      <MyContentEntryWaterfall v-if="visible_drafts.length" v-slot="{ items }" :items="visible_drafts">
        <MyContentStoryCard v-for="draft in items" :key="draft.id" :draft="draft" :active_labels="activeLabels" />
      </MyContentEntryWaterfall>
      <div v-else-if="data && (! error || loading)" class="py-8 text-center text-sm text-slate-500 dark:text-slate-400">
        {{ data.items.length ? '没有符合筛选条件的草稿~' : '还没有草稿~' }}
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { useStoryDraftList } from '~/features/content/kinds/story/draft-list'
import { draft_label } from '~/features/content/kinds/story/story-presentation'

const activeLabels = defineModel<Set<string>>('activeLabels', { default: () => new Set<string>() })
const draft_list = useStoryDraftList()
const { data, loading, error, refresh } = draft_list
const labels = computed(() => [... new Set(data.value?.items.map(draft_label))].sort((a, b) => a.localeCompare(b, 'zh-CN')))
const visible_drafts = computed(() => {
  const drafts = data.value?.items ?? []
  return activeLabels.value.size ? drafts.filter(draft => activeLabels.value.has(draft_label(draft))) : drafts
})

function toggle_label(label: string) {
  const next = new Set(activeLabels.value)
  if (! next.delete(label))
    next.add(label)
  activeLabels.value = next
}

// Holds the published list during a client-side switch (see the boundary in pages/story/index.vue).
// Skipped while hydrating: drafts load in the browser only, so the page hydrates against the SSR loading state.
if (! useNuxtApp().isHydrating)
  await draft_list.ready
</script>
