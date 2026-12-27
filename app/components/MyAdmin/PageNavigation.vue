<template>
  <Paginator
    v-if="total > rows" :key="revision" :aria-label="label" :inert="busy"
    :first="(page - 1) * rows" :rows="rows" :total-records="total"
    :pt="{ content: { class: 'min-w-0 flex-wrap justify-center' }, pages: { class: 'flex-wrap' } }"
    template="CurrentPageReport PrevPageLink PageLinks NextPageLink"
    current-page-report-template="{first} ~ {last} / {totalRecords}"
    @page="change_page"
  />
</template>

<script setup lang="ts">
const props = defineProps<{ label: string, page: number, rows: number, total: number, busy: boolean }>()
const emit = defineEmits<{ change: [page: number] }>()
const revision = ref(0)
function change_page(event: { page: number }) {
  // Keep the confirmed page selected while the requested page is loading.
  revision.value ++
  if (! props.busy && event.page + 1 !== props.page)
    emit('change', event.page + 1)
}
</script>
