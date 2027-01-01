<template>
  <MyHeightSection v-if="active" tag="section">
    <div class="mb-6 flex flex-wrap items-center gap-3">
      <h2>
        登录记录
      </h2>
      <SelectButton
        v-if="! isViewingOther || sessions"
        v-model="session_filter"
        :class="isViewingOther ? 'order-last sm:order-none' : 'ml-auto'"
        :options="session_filter_options"
        option-label="label"
        option-value="value"
        :allow-empty="false"
        size="small"
        aria-label="登录记录筛选"
      >
        <template #option="{ option }">
          <span>
            <MyIcon :name="option.icon" class="me-1.5" />{{ option.label }}
          </span>
        </template>
      </SelectButton>
      <div v-if="isViewingOther && sessions" class="ml-auto flex items-center gap-1">
        <Button label="收起" severity="secondary" text size="small" :disabled="busy" @click="collapse" />
        <Button label="刷新（受审计）" severity="secondary" outlined size="small" class="!px-2" :loading="loading" :disabled="busy" :aria-busy="loading" @click="refresh">
          <template #icon>
            <MyIcon name="lucide:refresh-cw" />
          </template>
        </Button>
      </div>
    </div>

    <div v-if="isViewingOther && ! sessions" class="flex justify-center">
      <Button
        :label="load_failed ? '重新加载（受审计）' : '管理登录设备（受审计）'"
        :loading="loading"
        :disabled="busy"
        :aria-busy="loading"
        @click="refresh"
      >
        <template #icon>
          <MyIcon name="lucide:monitor-smartphone" />
        </template>
      </Button>
    </div>

    <div v-if="! isViewingOther && sessions?.legacy_observation" class="mb-4 flex flex-wrap items-center justify-between gap-2">
      <span class="text-sm text-muted-color">可撤回旧版近 {{ observation_hours }} 小时内的可选设备观察授权。登录记录与必要的限流记录会保留。</span>
      <Button label="撤回旧版授权" severity="secondary" size="small" outlined :loading="withdrawing" @click="confirm_withdrawal" />
    </div>

    <MyLoading :active="! isViewingOther && ! sessions && loading" compact label="正在加载登录记录" />
    <MyContentListLoadError v-if="! isViewingOther && ! sessions && ! loading && load_failed" class="py-8" @retry="refresh" />
    <div v-else-if="visible_sessions.length" class="mt-4 columns-1 gap-4 md:columns-2">
      <div
        v-for="record in visible_sessions"
        :key="record.id"
        class="card mb-4 break-inside-avoid p-6 [box-shadow:none] last:mb-0"
      >
        <div class="flex flex-wrap items-start justify-between gap-2">
          <div class="w-full min-w-0">
            <div class="flex flex-wrap gap-x-2 items-center">
              <div class="text-slate-500 dark:text-slate-400">
                <span class="break-words text-lg font-semibold">{{ record.device }}</span>
                <span v-if="record.is_current" class="ms-2 text-sm">(当前设备)</span>
              </div>
            </div>
            <div class="mt-1.5 w-full flex items-center justify-between">
              <MyBadge outlined :type="session_status_severity(record)">
                {{ session_status_text(record) }}
              </MyBadge>
              <Button
                v-if="! record.is_current && ! inactive(record) && profile.editable"
                size="small"
                severity="secondary"
                text
                :loading="pending_id === record.id"
                :disabled="busy"
                label="强制退出"
                @click="confirm_force_logout($event, record.id)"
              >
                <template #icon>
                  <MyIcon name="lucide:log-out" />
                </template>
              </Button>
            </div>
          </div>
        </div>

        <div class="mt-3 flex flex-wrap gap-2">
          <MyBadge outlined type="raw" class="max-w-full break-all">
            <MyIcon name="lucide:globe" class="me-1 shrink-0" aria-hidden="true" />
            IP：{{ record.ip || '-' }}
          </MyBadge>
          <MyBadge v-if="record.login_at" outlined type="raw">
            <MyIcon name="lucide:log-in" class="me-1 shrink-0" aria-hidden="true" />
            {{ relative_time_format(record.login_at, time_context, { expected: 'past' }) }} 登录
          </MyBadge>
          <MyBadge outlined type="raw">
            <MyIcon name="lucide:activity" class="me-1 shrink-0" aria-hidden="true" />
            {{ relative_time_format(record.last_seen_at, time_context, { expected: 'past' }) }} 活跃
          </MyBadge>
        </div>
      </div>
    </div>

    <div v-else-if="sessions" class="my-4 w-full text-center text-slate-500 dark:text-slate-400">
      ？！暂无记录！？
    </div>
  </MyHeightSection>
</template>

<script setup lang="ts">
import type { SessionRecord } from '@shared/types/session'
import type { Profile } from '@shared/types/user'
import { observation_hours } from '@shared/device-observation'
import { useAccountSessions } from '~/features/account/profile'

const props = defineProps<{
  profile: Profile
  isViewingOther: boolean
}>()
const { confirm_require } = useMyConfirm()
const time_context = useDisplayTimeContext()
const profile = toRef(props, 'profile')
const is_viewing_other = toRef(props, 'isViewingOther')
const { sessions, active, loading, load_failed, pending_id, ready, refresh, clear_sessions, force_logout, withdrawing, withdraw_observations } = useAccountSessions(profile, is_viewing_other)
const busy = computed(() => pending_id.value !== null || (props.isViewingOther && loading.value))
await ready

type SessionFilter = 'valid' | 'expired'
const session_filter_options: { label: string, value: SessionFilter, icon: string }[] = [
  { label: '有效', value: 'valid', icon: 'lucide:circle-check' },
  { label: '已失效', value: 'expired', icon: 'lucide:hourglass' },
]
const session_filter = ref<SessionFilter>('valid')
function collapse() {
  clear_sessions()
  session_filter.value = 'valid'
}

function inactive(record: SessionRecord) {
  return record.is_expired || record.is_logged_out
}
const visible_sessions = computed(() => {
  const records = sessions.value?.records ?? []
  return records.filter(record => inactive(record) === (session_filter.value === 'expired'))
})

function confirm_withdrawal(event: Event) {
  confirm_require(event, '撤回旧版可选设备观察授权并删除相关观察记录？', withdraw_observations)
}

function confirm_force_logout(event: Event, id: number) {
  confirm_require(event, '确定要强制退出该设备吗？', () => force_logout(id))
}

function session_status_text(record: SessionRecord) {
  if (record.is_logged_out)
    return '已退出'
  if (record.is_expired)
    return '已过期'
  return record.is_online ? '在线' : '离线'
}

function session_status_severity(record: SessionRecord) {
  return ! inactive(record) && record.is_online ? 'success' : 'info'
}
</script>
