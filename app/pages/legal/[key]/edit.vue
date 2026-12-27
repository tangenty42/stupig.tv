<template>
  <div class="mx-auto max-w-5xl py-10">
    <MyAdminPoliciesView v-if="allowed" surface="edit" :policy_key="key" @access-denied="navigateTo(`/legal/${key}`)" />
  </div>
</template>

<script setup lang="ts">
import { has_permission } from '@shared/permissions'
import { providePolicyCenter } from '~/features/account/policy-center'

definePageMeta({ update_in_editor_toolbar: true, key: route => route.path })
const route = useRoute()
const { user } = useAuth()
const key = String(route.params.key)
providePolicyCenter()
const allowed = computed(() => has_permission(user.value, 'policy_access', 'full'))
if (! allowed.value)
  await navigateTo(`/legal/${key}`, { replace: true })
watch(allowed, (value) => {
  if (! value)
    void navigateTo(`/legal/${key}`, { replace: true })
})
useSeoMeta({ robots: 'noindex, nofollow' })
</script>
