<template>
  <div
    v-if="item.kind !== 'document'" role="group" :aria-label="item.title"
    class="inline-flex max-w-full flex-wrap items-center justify-center gap-1 rounded-full bg-white p-1 text-sm shadow-sm dark:bg-slate-900"
  >
    <span v-if="item.pending" role="status" class="px-2 text-xs font-bold text-muted-color">
      {{ label.text }}
    </span>
    <button v-if="item.kind === 'notice'" type="button" class="inline-flex rounded-full disabled:opacity-60" :disabled="pending" @click="save(item, 'acknowledged')">
      <MyBadge button type="success" outlined>
        <MyIcon name="lucide:check-check" size="1em" class="me-1" />我已知悉
      </MyBadge>
    </button>
    <SelectButton
      v-else
      :model-value="proposed ?? selected" :options="options" option-label="text" option-value="value" data-key="value"
      :allow-empty="false" :disabled="pending" aria-label="选择回答" unstyled
      class="inline-flex max-w-full flex-wrap items-center justify-center gap-1 md:justify-end"
      :pt="{ pcToggleButton: { root: 'inline-flex rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-60' } }"
      @change="choose($event, item)"
    >
      <template #option="{ option }">
        <MyBadge button :type="option.type" :outlined="selected !== option.value">
          <MyIcon :name="option.icon" size="1em" class="me-1" />{{ option.text }}
        </MyBadge>
      </template>
    </SelectButton>
  </div>
</template>

<script setup lang="ts">
import type { PolicyDecision } from '@shared/policies'
import type { SelectButtonChangeEvent } from 'primevue/selectbutton'
import type { PolicyItem, useChoices } from '~/features/account/policies'
import { answer_label, choice_labels, personal_label } from '~/features/account/policy-center'

const props = defineProps<{ account: number, item: PolicyItem, choices: ReturnType<typeof useChoices> }>()
const { answer, pending } = props.choices
const { user } = useAuth()
const { confirm_require } = useMyConfirm()
const label = computed(() => personal_label(props.item))
const selected = computed(() => props.item.pending ? null : props.item.answer)
const proposed = ref<PolicyItem['answer']>()
function answer_option(value: PolicyDecision, action: string) {
  return { ... answer_label(value), value, text: selected.value === value ? label.value.text : action }
}
const options = computed(() => {
  const item = props.item
  const labels = choice_labels(item)
  const withdraw = item.kind === 'sharing' && (item.valid || item.answer === 'withdrawn')
  return [
    withdraw ? answer_option('withdrawn', '撤回共享') : answer_option('declined', labels.no),
    answer_option('accepted', labels.yes),
  ]
})
function choose({ originalEvent, value }: SelectButtonChangeEvent, item: PolicyItem) {
  // SelectButton caches clicks internally. Reapply the saved answer before confirmation or a failed request can leave a stale selection.
  proposed.value = value
  void nextTick(() => {
    proposed.value = undefined
  })
  if (value === 'withdrawn')
    return withdraw_sharing(originalEvent, item)
  return save(item, value)
}
function withdraw_sharing(event: Event, item: PolicyItem) {
  if (item.key !== 'story_visits')
    return save(item, 'withdrawn')
  const account = props.account
  confirm_require(event, '关闭共享会清除你在所有档案的到访记录。即使重新开启共享，也无法恢复这些记录。', () => {
    if (account === props.account && account === user.value?.id)
      void save(item, 'withdrawn')
  }, { rejectLabel: '取消', acceptLabel: '关闭共享并清除记录', acceptProps: { severity: 'danger' } })
}
async function save(item: PolicyItem, decision: PolicyDecision) {
  if (props.account === user.value?.id && props.item.id === item.id && props.item.previous === item.previous)
    await answer(item, decision, 'settings')
}
</script>
