<template>
  <div class="mx-auto max-w-5xl">
    <header v-if="! entry" class="space-y-4 pt-8">
      <h1 class="text-2xl font-semibold sm:text-3xl">
        协议与政策
      </h1>
      <p v-if="! user" class="text-sm text-muted-color">
        登录后可在当前生效的协议阅读页管理个人选择。
      </p>
    </header>
    <div v-if="user && (choices.failed.value || failed)" class="flex items-center gap-3 py-4 text-sm" role="alert">
      {{ choices.failed.value ? '我的决定加载失败' : '版本决定加载失败' }}
      <Button size="small" outlined label="重新加载" @click="choices.failed.value ? choices.refresh() : retry()" />
    </div>
    <div :class="{ 'min-w-0 py-8 [overflow-wrap:anywhere]': ! version }">
      <MyAdminPoliciesView
        v-if="full && ! version" :key="user?.id" :surface="entry ? 'detail' : 'list'"
        :policy_key="entry" @access-denied="denied = true"
      />
      <MyPolicyReader v-else :key="full ? user?.id : 'public'" :entry-key="entry" :version="version" :full="full" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { has_permission } from '@shared/permissions'
import { providePolicyCenter } from '~/features/account/policy-center'

definePageMeta({ key: route => route.path })
const route = useRoute()
const { user } = useAuth()
const denied = ref(false)
const full = computed(() => ! denied.value && has_permission(user.value, 'policy_access', 'full'))
const parts = route.params.path
const [entry, version, ... extra] = Array.isArray(parts) ? parts : [parts]
if (extra.length || (entry && ! /^[a-z][a-z0-9_]{1,47}$/.test(entry))
  || (version && version !== 'latest' && (! /^[1-9]\d*$/.test(version) || Number(version) > 4_294_967_295))) {
  throw createError({ statusCode: 404 })
}
const { choices, failed, retry } = providePolicyCenter(entry, version)
useHead({ title: '协议与政策' })
</script>
