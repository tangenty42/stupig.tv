<template>
  <section class="space-y-4" :aria-busy="busy">
    <h2 ref="results" tabindex="-1" class="sr-only">
      协议事项
    </h2>
    <MyLoadingRegion :active="! items && busy" label="正在加载协议">
      <MyLoadError v-if="! items" message="协议加载失败" />
      <MyContentEntryWaterfall v-else-if="items.length" v-slot="{ items: column }" :items="items">
        <MyContentEntryCard
          v-for="entry in column" :key="entry.key" :to="`/legal/${entry.key}`"
          v-bind="summary(entry, !! full)"
        />
      </MyContentEntryWaterfall>
      <p v-else role="status" class="py-8 text-center text-sm text-muted-color">
        暂无协议事项
      </p>
      <MyAdminPageNavigation
        v-if="items && pagination" class="mt-4" label="协议分页" :page="pagination.page"
        :rows="pagination.page_size" :total="pagination.total" :busy="busy" @change="$emit('change', $event)"
      />
    </MyLoadingRegion>
  </section>
</template>

<script setup lang="ts">
import { usePolicyCardSummary } from '~/features/content/kinds/legal/policy-card'

type Api = ReturnType<typeof useApi>
type Directory = Awaited<ReturnType<Api['manage_policies']['list']['query']>>
type Entry = Awaited<ReturnType<Api['policies']['listPublic']['query']>>[number]
  | Directory['items'][number]

const props = defineProps<{ items?: Entry[], busy: boolean, full?: boolean, pagination?: Directory['pagination'] }>()
defineEmits<{ change: [page: number] }>()
const summary = usePolicyCardSummary()

const results = useTemplateRef<HTMLHeadingElement>('results')
watch(() => props.pagination?.page ?? 1, () => {
  results.value?.focus({ preventScroll: true })
  results.value?.scrollIntoView({ block: 'start' })
}, { flush: 'post' })
</script>
