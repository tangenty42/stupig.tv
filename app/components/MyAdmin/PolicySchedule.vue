<template>
  <Button type="button" label="取消排期" severity="danger" size="small" :loading="busy" @click="cancel">
    <template #icon>
      <MyIcon name="lucide:x" />
    </template>
  </Button>
</template>

<script setup lang="ts">
const props = defineProps<{ entryKey: string, versionId: string }>()
const emit = defineEmits<{ cancelled: [] }>()
const { manage_policies } = useApi()
const { user } = useAuth()
const { confirm_require } = useMyConfirm()
const toast = useMyToast()
const busy = ref(false)
let disposed = false
onBeforeUnmount(() => {
  disposed = true
})

function cancel(event: Event) {
  const actor = user.value?.id
  const { entryKey: key, versionId: id } = props
  const active = () => ! disposed && actor === user.value?.id && key === props.entryKey && id === props.versionId
  confirm_require(event, '取消本次排期？已冻结的附件不会解冻！！', async () => {
    if (! actor || ! active() || busy.value)
      return
    busy.value = true
    try {
      await manage_policies.cancelSchedule.mutate({ key, id })
      if (active())
        emit('cancelled')
    }
    catch (error) {
      if (active()) {
        toast.error(error)
        busy.value = false
      }
    }
  })
}
</script>
