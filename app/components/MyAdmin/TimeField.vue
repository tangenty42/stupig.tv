<template>
  <IconField>
    <InputText
      :id="inputId" readonly fluid class="caret-transparent enabled:cursor-pointer" aria-haspopup="dialog" :aria-expanded="visible"
      :model-value="value ? local_datetime_input(value) : ''" :placeholder="placeholder"
      :disabled="disabled" :invalid="invalid"
      @blur="! visible && emit('blur')"
      @click="visible = true" @keydown.enter.prevent="visible = true" @keydown.space.prevent="visible = true"
    />
    <InputIcon class="pointer-events-none">
      <MyIcon name="lucide:calendar" aria-hidden="true" />
    </InputIcon>
  </IconField>
  <MyDialog v-model:visible="visible" :header="label" @after-hide="emit('blur')">
    <Form :id="form_id" :initial-values="{ time: value }" @submit="apply">
      <MyFormField name="time" :input-id="`${inputId}-calendar`" label="本机时间" as="DatePicker" :extra="{ showTime: true, hourFormat: '24' }" />
    </Form>
    <template #footer>
      <Button type="submit" :form="form_id" label="确定" :disabled="disabled">
        <template #icon>
          <MyIcon name="lucide:check" />
        </template>
      </Button>
    </template>
  </MyDialog>
</template>

<script setup lang="ts">
import type { FormSubmitEvent } from '@primevue/forms'
import { Form } from '@primevue/forms'
import { local_datetime_input } from '~/utils/time'

const props = defineProps<{ inputId: string, label: string, placeholder: string, disabled?: boolean, invalid?: boolean }>()
const emit = defineEmits<{ blur: [] }>()
const value = defineModel<Date | null>({ required: true })
const visible = ref(false)
const form_id = computed(() => `${props.inputId}-form`)

function apply(event: FormSubmitEvent) {
  if (! event.valid || props.disabled)
    return
  value.value = event.values.time ?? null
  visible.value = false
}
</script>
