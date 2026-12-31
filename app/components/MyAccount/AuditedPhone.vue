<template>
  <span class="tabular-nums">
    {{ prefix }}
    <button
      v-if="allowed"
      type="button"
      class="link relative max-w-full disabled:cursor-wait"
      :disabled="pending"
      :aria-busy="pending"
      :aria-label="pending ? '正在加载手机号' : undefined"
      :title="revealed ? '收起手机号' : '查看完整手机号（受审计）'"
      @click.stop="toggle"
    >
      <span :class="{ invisible: pending }">{{ revealed ?? `${masked}（受审计）` }}</span>
      <MyIcon v-if="pending" name="lucide:loader-circle" class="absolute inset-0 m-auto motion-safe:animate-spin" />
    </button>
    <span v-else>{{ masked }}</span>
  </span>
</template>

<script setup lang="ts">
import { has_permission } from '@shared/permissions'
import { get_error_status } from '~/composables/useApi'

const props = defineProps<{ targetId: number, masked: string, canView: boolean, prefix?: string }>()
const { user } = useAuth()
const { admin } = useApi()
const { error } = useMyToast()
const allowed = computed(() => props.canView && has_permission(user.value, 'admin_access', 'full'))
// Keep the result out of the profile, the list snapshot and the Nuxt payload.
const revealed = ref<string | null>(null)
const pending = ref(false)
let generation = 0

function conceal() {
  generation ++
  revealed.value = null
  pending.value = false
}
watch([() => props.targetId, () => props.masked, () => user.value?.id, allowed], conceal, { flush: 'sync' })
onBeforeUnmount(conceal)

async function toggle() {
  if (! allowed.value || pending.value)
    return
  if (revealed.value)
    return conceal()
  const request = generation
  pending.value = true
  try {
    const result = await admin.view_phone(props.targetId)
    if (request === generation)
      revealed.value = result.phone
  }
  catch (ex) {
    if (request === generation && get_error_status(ex) !== 401)
      error(ex)
  }
  finally {
    if (request === generation)
      pending.value = false
  }
}
</script>
