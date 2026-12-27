<template>
  <div class="min-w-0 text-sm leading-6 [overflow-wrap:anywhere]">
    <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
      <h3 class="text-xl font-semibold leading-snug text-slate-950 dark:text-white">
        {{ item.title }}
      </h3>
      <div class="min-w-0 flex flex-wrap items-center gap-1.5 font-normal">
        <MyContentEntryLabels :labels="labels" />
        <MyBadge type="info" outlined>
          <time v-if="item.effective_at" :datetime="item.effective_at" :title="datetime_format(item.effective_at, time_context.timezone)">
            {{ relative_time_format(item.effective_at, time_context) }} 生效
          </time>
          <template v-else>
            发布后立即生效
          </template>
        </MyBadge>
        <MyBadge v-if="question" :type="renewal ? 'warning' : 'info'" outlined>
          {{ renewal ? '再次确认' : '首次询问' }}
        </MyBadge>
        <slot />
      </div>
    </div>
    <p v-if="item.description" class="mt-2 whitespace-pre-wrap font-normal text-muted-color">
      {{ item.description }}
    </p>
  </div>
</template>

<script setup lang="ts">
import type { PolicyCardItem } from '~/features/account/policies'
import { has_permission } from '@shared/permissions'
import { policy_identity, policy_version_label } from '~/features/content/kinds/legal/policy-labels'

const props = defineProps<{ item: PolicyCardItem, question?: boolean }>()
const { user } = useAuth()
const labels = computed(() => {
  const { item } = props
  const version = policy_version_label(item.version, item.version_state ?? 'current')
  return has_permission(user.value, 'policy_access', 'full') ? [policy_identity(item.kind, item.key), version] : [version]
})
const renewal = computed(() => !! props.item.answered_version || props.item.paused)
const time_context = useDisplayTimeContext()
</script>
