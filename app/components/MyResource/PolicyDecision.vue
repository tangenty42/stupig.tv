<template>
  <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-3">
    <dt class="self-center text-muted-color">
      协议
    </dt>
    <dd class="min-w-0">
      <MyContentEntryCard
        :to="`/legal/${data.key}/${data.version}`" :title="data.title"
        :labels="[policy_version_label(data.version, data.is_current ? 'current' : 'history')]"
        :secondary-labels="[recorded_answer_label(data.decision)]"
      />
    </dd>
    <dt class="text-muted-color">
      申报来源
    </dt>
    <dd>{{ data.decision === 'withdrawn' ? '共享撤回接口' : sources[data.source] ?? '其他' }}</dd>
    <dt class="text-muted-color">
      决定时间
    </dt>
    <dd><time :datetime="data.at">{{ datetime_format(data.at, time.timezone) }}</time></dd>
    <dt class="text-muted-color">
      决定编号
    </dt>
    <dd class="break-all">
      <MyRecordId :id="data.id" type="decision" />
    </dd>
  </dl>
</template>

<script setup lang="ts">
import type { PolicyDecision } from '@shared/types/resource'
import { recorded_answer_label } from '~/features/account/policy-center'
import { policy_version_label } from '~/features/content/kinds/legal/policy-labels'

defineProps<{ data: PolicyDecision }>()
const time = useDisplayTimeContext()
const sources: Record<string, string> = { registration: '注册', prompt: '询问弹窗', settings: '协议阅读页' }
</script>
