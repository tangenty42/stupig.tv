<template>
  <MyDialog
    :visible="eligible && owns_prompt" header="隐私与协议" :closable="false"
    panel_class="max-w-[36rem] [&>.p-dialog-header]:rounded-t-[inherit] [&>.p-dialog-header]:bg-slate-50 dark:[&>.p-dialog-header]:bg-slate-800/60 [&>.p-dialog-content]:pt-4"
  >
    <template #header>
      <div v-if="item" :key="item.id" ref="step" tabindex="-1" class="min-w-0 flex-1 overflow-y-auto max-h-[30dvh]" aria-live="polite">
        <MyAccountPolicyHeading :item="item" question />
      </div>
    </template>
    <MyAccountPolicyBrief v-if="item" :key="item.id" :item="item" embedded />
    <template #footer>
      <MyAccountPolicyChoices v-if="item" :item="item" :pending="pending" @choose="save" />
    </template>
  </MyDialog>
</template>

<script setup lang="ts">
import { useChoices } from '~/features/account/policies'

const props = defineProps<{ blocked: boolean }>()
const route = useRoute()
const { showing } = useCaptcha()
const { data, answer, pending } = useChoices()
// Defer this edition across tabs for the current login without recording an answer.
const deferred = useLocalStorage('stupig:policy:deferred', { session: '', versions: [] as string[] }, { flush: 'sync', writeDefaults: false })
const skipped = computed(() => deferred.value.session === data.value?.session ? deferred.value.versions : [])
const item = computed(() => data.value?.items.find(row => row.pending && (row.kind !== 'notice' || ! skipped.value.includes(row.id))))
const step = ref<HTMLElement>()
// Return to the new explanation before the next choice.
watch(step, (current, previous) => {
  if (current && previous)
    current.focus({ preventScroll: true })
  const content = current?.closest('[role="dialog"]')?.querySelector('.p-dialog-content')
  if (content)
    content.scrollTop = 0
}, { flush: 'post' })
// Only the numbered reading page opened from the prompt can skip it.
const reading = computed(() => route.query.from === 'policy-prompt'
  && /^\/legal\/[a-z][a-z0-9_]{1,47}\/[1-9]\d*$/.test(route.path))
function save(yes: boolean) {
  if (! item.value || ! data.value || pending.value)
    return
  if (item.value.kind === 'notice' && ! yes) {
    deferred.value = { session: data.value.session, versions: [... skipped.value, item.value.id] }
    return
  }
  return answer(item.value, item.value.kind === 'notice' ? 'acknowledged' : yes ? 'accepted' : 'declined', 'prompt')
}
// A hidden tab must neither acquire nor retain the session's prompt lock.
const visibility = useDocumentVisibility()
const eligible = computed(() => visibility.value === 'visible' && !! item.value && ! props.blocked && ! showing.value && ! reading.value)
const owns_prompt = ref(false)
watch([eligible, () => data.value?.session], ([enabled, session], _, cleanup) => {
  owns_prompt.value = false
  if (! enabled || ! session || ! import.meta.client)
    return
  if (! navigator.locks) {
    owns_prompt.value = true
    return
  }
  const abort = new AbortController()
  cleanup(() => abort.abort())
  void navigator.locks.request(`stupig:policy:${session}`, { signal: abort.signal }, async () => {
    if (abort.signal.aborted || ! eligible.value)
      return
    owns_prompt.value = true
    await new Promise<void>(resolve => abort.signal.addEventListener('abort', () => resolve(), { once: true }))
  }).catch(() => {
    if (! abort.signal.aborted)
      owns_prompt.value = true
  })
}, { immediate: true, flush: 'sync' })
</script>
