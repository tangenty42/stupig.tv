<template>
  <div class="min-w-0 space-y-8 [overflow-wrap:anywhere] sm:space-y-12">
    <slot name="header" :updated_at="updated" />
    <SelectButton
      v-if="full" :model-value="scope" :options="scopes" option-label="label" option-value="value"
      :allow-empty="false" aria-label="记录类型" size="small" @update:model-value="change_scope"
    />
    <MyAdminSectionCard title="筛选">
      <Form :key="form_key" v-slot="$form" :initial-values="empty_ids" :resolver="resolver" :validate-on-value-update="false" validate-on-blur autocomplete="off" class="space-y-4" @submit="submit">
        <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div v-for="field in selectors" :key="field.key" class="min-w-0">
            <label :for="field.key" class="form-label">{{ field.label }}</label>
            <MultiSelect
              :model-value="form[field.key]" :input-id="field.key" :aria-label="field.label" :options="field.options"
              :max-selected-labels="2" selected-items-label="已选 {0} 项" :show-toggle-all="false"
              option-label="label" option-value="value" fluid show-clear :placeholder="`全部${field.label}`"
              :filter="field.options.length >= 6" :filter-fields="['label', 'value', 'code']" empty-filter-message="找不到匹配项"
              :pt="{ pcFilter: { root: { 'aria-label': `搜索${field.label}名称或代码` } } }"
              :disabled="! field.options.length"
              @update:model-value="form[field.key] = $event ?? []"
            >
              <template #option="{ option }">
                <span class="flex w-full min-w-0 items-center justify-between gap-3 whitespace-normal [overflow-wrap:anywhere]">
                  <span>{{ option.label }}</span>
                  <span v-if="option.value !== option.label" class="max-w-[55%] text-right text-xs text-slate-500 dark:text-slate-400">{{ option.code ?? option.value }}</span>
                </span>
              </template>
            </MultiSelect>
          </div>
          <MyFormField v-if="full" name="user_id" label="用户 ID（受审计）" :placeholder="audit_only ? '查阅人或查阅对象' : '操作者、大手发力者或操作对象'" autocomplete="off" class="min-w-0" />
          <MyFormField name="record_id" :label="audit_only ? '审计编号' : '操作编号'" :placeholder="audit_only ? 'AUD #42' : 'OP #42'" autocomplete="off" class="min-w-0" />
          <MyFormField v-if="! audit_only && sensitive && app_id" name="uuid" label="TSI UUID（受审计）" autocomplete="off" class="min-w-0" />
        </div>
        <div class="grid gap-4 sm:grid-cols-2">
          <div v-for="field in times" :key="field.key" class="min-w-0">
            <label :for="field.key" class="form-label">{{ field.label }}</label>
            <MyAdminTimeField v-model="form[field.key]" :input-id="field.key" :label="field.label" :placeholder="field.placeholder" />
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-3">
          <div class="flex flex-wrap items-center gap-2" role="group" aria-label="快捷时间范围">
            <button v-for="hours in [1, 24, 168]" :key="hours" type="button" :aria-pressed="selected_hours === hours" @click="recent(hours)">
              <MyBadge type="info" button :outlined="selected_hours !== hours">
                {{ hours === 168 ? '近 7 天' : `近 ${hours} 小时` }}
              </MyBadge>
            </button>
          </div>
          <MyAdminQueryButtons class="ml-auto" :busy="busy" :audited="!! ($form.user_id?.value?.trim() || $form.uuid?.value?.trim())" @reset="reset" />
        </div>
      </Form>
      <MyLoadError v-if="failed_at === 'time'" class="mt-3" :message="error" />
    </MyAdminSectionCard>
    <MyLoadingRegion :active="querying && ! page" :label="`正在加载${list_title}`">
      <section
        v-if="page || query_error" :aria-label="audit_only ? '受审计查阅概览' : '操作概览'"
        :aria-busy="querying" class="transition-opacity duration-200" :class="{ 'opacity-60': querying }"
      >
        <MyBadge v-if="page && applied.uuid" type="warning" outlined class="mb-3">
          身份反查
        </MyBadge>
        <MyLoadError v-if="query_error" class="!py-6" :message="error" />
        <p v-else-if="! total" role="status" class="py-6 text-center text-sm text-muted-color">
          没有匹配的{{ list_title }}，请调整筛选条件或时间范围
        </p>
        <div v-if="total && audit_only">
          <h2 class="mb-4">
            受审计查阅
          </h2>
          <dl class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8.75rem),1fr))] gap-3">
            <div v-for="item in page?.audits" :key="item.action" class="card min-w-0 bg-slate-50 p-3 text-slate-700 dark:bg-slate-800/50 dark:text-slate-300">
              <dt class="mb-2 text-sm font-medium">
                {{ audit_types[item.action].label }}
              </dt>
              <MyAdminMetricValue :value="item.count" />
            </div>
          </dl>
        </div>
        <div v-else-if="total" class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div v-for="item in page?.summary" :key="item.action" class="card min-w-0 bg-slate-50 px-4 py-3 text-slate-700 dark:bg-slate-800/50 dark:text-slate-300">
            <h3 class="text-sm font-medium">
              {{ translate(item.action) }}
            </h3>
            <dl class="mt-3 grid grid-cols-12 gap-x-2 gap-y-3">
              <div v-for="(metric, position) in metrics" :key="metric.key" class="min-w-0" :class="[metric.color, position < 4 ? 'col-span-3' : 'col-span-4']">
                <dt class="text-xs">
                  {{ metric.label }}
                </dt>
                <MyAdminMetricValue :value="item[metric.key]" :percent-of="metric.key === 'degraded' ? item.required : undefined" />
              </div>
            </dl>
          </div>
        </div>
      </section>
      <MyAdminSectionCard
        v-if="page && total" ref="records" :title="list_title"
        :aria-busy="querying" class="mt-8 sm:mt-12 transition-opacity duration-200" :class="{ 'opacity-60': querying }"
      >
        <p v-if="audited_page" class="mb-1 text-center text-sm text-muted-color">
          翻页或调整每页条数（受审计）
        </p>
        <Paginator
          :key="pagination_key" :aria-label="`${list_title}分页${audited_page ? '（受审计）' : ''}`" class="mb-3" :inert="busy"
          :first="index * page_size" :rows="page_size" :total-records="total"
          :rows-per-page-options="rows_per_page_options"
          :pt="{ content: { class: 'min-w-0 flex-wrap justify-center' }, pages: { class: 'flex-wrap' } }"
          template="CurrentPageReport PrevPageLink PageLinks NextPageLink RowsPerPageDropdown"
          current-page-report-template="{first} ~ {last} / {totalRecords}"
          @page="change_page"
        />
        <p v-if="! page.items.length" class="py-4 text-center text-sm text-muted-color">
          本页记录已过期，请返回上一页或重新查询
        </p>
        <MyAdminDetailTable v-else :label="list_title">
          <template #columns>
            <thead class="border-b border-slate-200 whitespace-nowrap text-muted-color dark:border-slate-700 [&_th]:py-3 [&_th]:font-medium">
              <tr>
                <th scope="col" class="pr-5 pl-3">
                  {{ audit_only ? '查阅事项' : '操作' }}
                </th>
                <th v-if="full" scope="col" class="pr-5">
                  {{ audit_only ? '查阅人' : '主体' }}
                </th>
                <th v-if="audit_only" scope="col" class="pr-5">
                  查阅对象
                </th>
                <th scope="col" class="pr-3 text-right">
                  时间
                </th>
              </tr>
            </thead>
          </template>
          <tr
            v-for="row in page.items" :key="row_key(row)" tabindex="0" aria-haspopup="dialog"
            :aria-busy="opening === row_key(row)" :aria-disabled="busy"
            class="relative transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
            :class="busy ? 'cursor-wait' : 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800'"
            @click="open(row, $event)" @keydown.enter.self.prevent="open(row, $event)" @keydown.space.self.prevent="open(row, $event)"
          >
            <th scope="row" class="pl-3">
              <div class="flex items-center gap-2 whitespace-nowrap">
                <MyBadge v-if="row.kind !== 'audit'" :type="tones[row.status] ?? 'info'" outlined>
                  {{ translate(row.status) }}
                </MyBadge>
                <span class="font-medium">{{ row.kind === 'audit' ? audit_types[row.action].label : translate(row.action) }}</span>
              </div>
              <MyLoading
                :active="opening === row_key(row)" compact label="正在加载操作详情"
                class="!absolute inset-0 z-10 flex !h-auto items-center justify-start overflow-clip bg-white/85 pl-3 dark:bg-slate-900/85 [&.loading-enter-active]:!delay-100 [&>div]:sticky [&>div]:left-3"
              />
              <MyLoadError v-if="failed_at === row_key(row)" class="!py-0" :message="error" />
            </th>
            <template v-if="row.kind === 'audit'">
              <td class="pr-5 whitespace-nowrap text-slate-600 dark:text-slate-300">
                <MyRecordId :id="row.actor_user_id" type="user" compact />
              </td>
              <td class="pr-5 whitespace-nowrap text-slate-600 dark:text-slate-300">
                <MyRecordId v-if="row.target_user_id" :id="row.target_user_id" type="user" compact />
                <MyRecordId v-else-if="row.action_log_id" :id="row.action_log_id" type="action" compact linked :disabled="busy" @open="follow($event, row)" />
                <template v-else>
                  —
                </template>
              </td>
            </template>
            <td v-else-if="full" class="pr-5 whitespace-nowrap text-slate-600 dark:text-slate-300">
              <template v-if="row.actor_user_id">
                <MyRecordId :id="row.actor_user_id" type="user" compact />
                <template v-if="row.target_user_id">
                  → <MyRecordId :id="row.target_user_id" type="user" compact />
                </template>
              </template>
              <template v-else-if="row.result_user_id">
                {{ result_role(row.action) }} <MyRecordId :id="row.result_user_id" type="user" compact />
              </template>
              <template v-else>
                匿名用户
              </template>
            </td>
            <td class="pr-3 text-right whitespace-nowrap text-muted-color tabular-nums">
              <time :datetime="row.created_at">{{ date(row.created_at) }}</time>
            </td>
          </tr>
        </MyAdminDetailTable>
        <MyLoadError v-if="failed_at === 'page'" class="mt-3" :message="error" />
      </MyAdminSectionCard>
    </MyLoadingRegion>
    <MyDialog :visible="!! (audit || detail)" :header="dialog_title" panel_class="max-w-lg" @update:visible="close">
      <template v-if="previous" #header>
        <div class="flex items-center gap-2">
          <button ref="backButton" type="button" aria-label="返回上一条查阅详情" class="inline-flex rounded-full p-2 hover:bg-surface-100 dark:hover:bg-surface-800" @click="back">
            <MyIcon name="lucide:arrow-left" />
          </button>
          <span class="p-dialog-title">{{ dialog_title }}</span>
        </div>
      </template>
      <MyLoading v-if="audit && busy" active compact label="正在加载关联记录" />
      <MyLoadError v-if="failed_at === 'linked'" class="mb-3 !py-0" :message="error" />
      <template v-for="(section, i) in audit_sections" :key="section.label">
        <MyDivider :label="section.label" class="!mx-0 mb-4" :class="{ 'mt-4': i > 0 }" />
        <dl ref="auditFields" class="grid grid-cols-[auto_minmax(0,1fr)] gap-3 text-sm">
          <template v-for="[key, value] in section.fields" :key="key">
            <dt class="text-muted-color">
              {{ key }}
            </dt>
            <dd class="break-all">
              <MyRecordId v-if="value && typeof value === 'object'" v-bind="value" :disabled="busy" @open="follow" />
              <template v-else>
                {{ value }}
              </template>
            </dd>
          </template>
        </dl>
      </template>
      <template v-if="detail">
        <MyDivider label="操作信息" class="!mx-0 mb-4" />
        <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-3 text-sm">
          <template v-for="[key, value] in values" :key="key">
            <dt class="text-sm text-muted-color">
              {{ key }}
            </dt>
            <dd class="break-all">
              <MyRecordId v-if="value && typeof value === 'object'" v-bind="value" />
              <template v-else>
                {{ value }}
              </template>
            </dd>
          </template>
        </dl>
        <template v-if="business.length">
          <MyDivider :label="detail.action === 'sms.send' ? '业务信息：短信发送' : '业务信息：设备识别凭证'" class="!mx-0 my-4" />
          <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-3 text-sm">
            <template v-for="[key, value] in business" :key="key">
              <dt class="text-muted-color">
                {{ key }}
              </dt>
              <dd class="break-all">
                {{ value }}
              </dd>
            </template>
          </dl>
        </template>
        <template v-else-if="detail.action === 'legal.respond' && detail.linked && can_read_decisions">
          <MyDivider label="业务信息：协议回答" class="!mx-0 my-4" />
          <Button
            v-if="! resource || resource === 'loading'" label="查看协议回答（受审计）"
            :loading="resource === 'loading'" :disabled="busy || resource === 'loading'" @click="load_resource(detail)"
          >
            <template #icon>
              <MyIcon name="lucide:eye" />
            </template>
          </Button>
          <MyResource v-else :resource="resource" @retry="load_resource(detail)" />
        </template>
        <MyDivider label="技术信息" class="!mx-0 my-4" />
        <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-3 text-sm">
          <template v-for="[key, value] in technical" :key="key">
            <dt class="text-muted-color">
              {{ key }}
            </dt>
            <dd class="break-all">
              <MyRecordId v-if="value && typeof value === 'object'" v-bind="value" />
              <template v-else>
                {{ value }}
              </template>
            </dd>
          </template>
        </dl>
        <div v-if="sensitive && ['new', 'reused'].includes(detail.identification)" class="mt-5 space-y-2 text-sm">
          <MyDivider label="敏感信息" class="!mx-0 mb-4" />
          <Button v-if="subject === undefined" label="查看敏感信息（受审计）" :loading="busy" @click="inspect(detail.id)">
            <template #icon>
              <MyIcon name="lucide:eye" />
            </template>
          </Button>
          <p v-else-if="subject === null">
            主体信息已过期
          </p>
          <Button v-else label="复制主体 TSI UUID" @click="copy(subject.uuid)">
            <template #icon>
              <MyIcon name="lucide:copy" />
            </template>
          </Button>
          <MyLoadError v-if="failed_at === 'inspect'" :message="error" />
        </div>
      </template>
    </MyDialog>
  </div>
</template>

<script setup lang="ts">
import type { FormSubmitEvent } from '@primevue/forms'
import type { RecordTarget, RecordType } from '~/features/admin/record-id'
import { Form } from '@primevue/forms'
import { zodResolver } from '@primevue/forms/resolvers/zod'
import { security_actions } from '@shared/device-observation'
import { has_permission } from '@shared/permissions'
import { settings } from '@shared/settings'
import * as z from 'zod'
import { get_error_status } from '~/composables/useApi'
import { rows_per_page_options } from '~/features/admin/pagination'
import { record_input } from '~/features/admin/record-id'

const emit = defineEmits<{ 'access-denied': [] }>()
const { admin } = useApi()
const toast = useMyToast()
const { user } = useAuth()
const time = useDisplayTimeContext()
const full = computed(() => has_permission(user.value, 'admin_access', 'full'))
const can_read_decisions = computed(() => full.value && has_permission(user.value, 'policy_access', 'full'))
const sensitive = computed(() => has_permission(user.value, 'action_subjects', 'inspect'))
const times = [
  { key: 'from', label: '开始时间', placeholder: '不限' },
  { key: 'to', label: '结束时间', placeholder: '现在' },
] as const
const app_id = useRuntimeConfig().public.thirdsword?.appId
const empty_ids = { user_id: '', record_id: '', uuid: '' }
const optional_uuid = z.string().trim().pipe(z.union([z.literal(''), z.uuid('请输入有效的 UUID')])).default('')
const form_key = ref(0)
type Scope = NonNullable<Parameters<typeof admin.list_actions>[0]['scope']>
const scope = ref<Scope>('action')
const resolver = computed(() => zodResolver(z.object({
  user_id: record_input('user'),
  record_id: record_input(scope.value),
  uuid: optional_uuid,
})))
const audit_only = computed(() => scope.value === 'audit')
const list_title = computed(() => audit_only.value ? '受审计查阅记录' : '操作记录')
const scopes: { label: string, value: Scope }[] = [
  { label: '操作记录', value: 'action' },
  { label: '受审计查阅记录', value: 'audit' },
]
function blank() {
  return {
    from: null as Date | null, to: null as Date | null,
    purpose: [] as string[], denied_by: [] as string[], result_code: [] as string[], action: [] as string[], status: [] as string[],
  }
}
const form = reactive(blank())
const action_names = {
  'legal.respond': '提交协议回答',
  'security.challenge': '申请设备识别凭证', 'auth.login.password': '密码登录', 'auth.login.phone': '验证码登录', 'auth.register': '注册', 'sms.send': '短信发送',
  'admin.reset_password': '重置用户密码',
  'admin.change_phone': '更换用户手机号',
  'admin.update_birthday': '修改用户生日',
  'admin.upload_avatar': '上传用户头像',
  'admin.delete_avatar': '删除用户头像',
  'admin.force_logout_session': '强退指定设备',
  'admin.ban': '封禁用户',
  'admin.unban': '解封用户',
  'admin.force_logout': '强退全部设备',
  'admin.set_verification': '设置用户认证',
  'admin.remove_verification': '移除用户认证',
  'admin.grant_admin': '设为管理员',
  'admin.revoke_admin': '撤销管理员身份',
  'admin.set_permissions': '修改用户权限',
} satisfies Record<Extract<ListRow, { kind: 'action' }>['action'], string>
// Display codes are independent of the stored access_type.
const audit_types = {
  phone_view: { label: '查看手机号', code: 'audit.view_phone' },
  phone_filter: { label: '按手机号筛选或排序', code: 'audit.filter_phone' },
  session_query: { label: '查看登录记录', code: 'audit.view_sessions' },
  user_query: { label: '查询用户记录', code: 'audit.query_user' },
  resource: { label: '查看关联资源', code: 'audit.view_resource' },
  inspect: { label: '查看敏感主体', code: 'audit.view_subject' },
  search_query: { label: '反查 TSI 身份', code: 'audit.search_identity' },
  search: { label: '反查命中操作', code: 'audit.search_hit' },
} satisfies Record<AuditRow['action'], { label: string, code: `audit.${string}` }>
const audit_options = Object.entries(audit_types).map(([value, item]) => ({ value, ... item }))
const audit_results = {
  pending: '待确认', resolved: '已解析', forbidden: '权限不足', missing: '记录缺失', unsupported: '暂不支持', failed: '解析失败',
} satisfies Record<NonNullable<AuditRow['resource_result']>, string>
const statuses = { pending: '进行中', succeeded: '成功', failed: '失败', unknown: '未知', rate_limited: '限流' }
const tones: Record<string, 'success' | 'error' | 'warning'> = { succeeded: 'success', failed: 'error', rate_limited: 'warning' }
const result_codes = {
  ok: '成功', window_limit: '时间窗口超限', daily_limit: '达到每日上限', cooldown: '冷却中',
  supplier_rejected: '短信服务商拒绝', supplier_unconfirmed: '短信发送未确认',
  credentials: '凭据错误', conflict: '操作冲突', rejected: '业务拒绝', indeterminate: '无法确定结果', interrupted: '操作中断',
}
const sms = { login: '登录', register: '注册', change_password: '修改密码', verify_old_phone: '验证旧手机号', change_phone: '换绑手机号' }
const rules: Record<string, string> = { challenge: '申请设备识别凭证', login: '登录', register: '注册', sms: '短信发送' }
const names: Record<string, string> = {
  ... action_names, ... statuses, ... result_codes, ... sms,
  ... Object.fromEntries(Object.entries(sms).map(([key, name]) => [`sms_${key}`, `${name}短信`])),
  login_password: '密码登录', login_phone: '验证码登录',
  disabled: '未配置', not_required: '未要求', new: '新建', reused: '复用', ambiguous: '不唯一', insufficient: '信息不足', unavailable: '服务不可用', configuration: '配置异常', timeout: '超时', upstream_limit: '上游限额',
}
function translate(key?: string | null) {
  return key ? names[key] ?? key : ''
}
function coded(key: string | null, labels: Record<string, string>) {
  if (! key)
    return ''
  const label = Object.hasOwn(labels, key) ? labels[key] : undefined
  return label && label !== key ? `${label} (${key})` : key
}
function date(value?: string | null) {
  return value ? datetime_format(value, time.value.timezone) : ''
}
const options = (keys: readonly string[], labels: Record<string, string> = names) => keys.map(value => ({ value, label: labels[value] ?? value }))
const sms_keys = Object.keys(sms)
// A retained record can refer to a rule removed from today's configuration.
const observed_rules = reactive(new Map<string, Set<string>>())
const selectors = computed(() => {
  if (audit_only.value)
    return [{ key: 'action', label: '受审计查阅类型', options: audit_options }] as const
  const matches = (action: string) => ! form.action.length || form.action.includes(action)
  const purposes = new Set([
    ... (matches('sms.send') ? sms_keys : []),
    ... (matches('security.challenge') ? security_actions : []),
  ])
  const applicable = new Set(Object.entries(settings.app.actions.rules)
    .filter(([, rule]) => ! form.action.length || rule.actions.some(matches))
    .map(([key]) => key))
  for (const [rule, actions] of observed_rules) {
    if (! form.action.length || form.action.some(action => actions.has(action)))
      applicable.add(rule)
  }
  return [
    { key: 'action', label: '操作', options: options(Object.keys(action_names)) },
    { key: 'status', label: '结果', options: options(Object.keys(statuses)) },
    { key: 'purpose', label: '用途', options: options([... purposes]) },
    { key: 'denied_by', label: '拒绝规则', options: options([... applicable], rules) },
    { key: 'result_code', label: '结果码', options: options(Object.keys(result_codes)) },
  ] as const
})
watch(() => form.action, () => {
  for (const { key, options } of selectors.value) {
    if (key === 'purpose' || key === 'denied_by')
      form[key] = form[key].filter(value => options.some(option => option.value === value))
  }
})
const metrics = [
  { key: 'admitted', label: '放行', color: 'text-primary-700 dark:text-primary-400' },
  { key: 'limited', label: '限流', color: 'text-amber-700 dark:text-amber-400' },
  { key: 'failed', label: '失败', color: 'text-red-600 dark:text-red-400' },
  { key: 'unknown', label: '未知', color: 'text-slate-500 dark:text-slate-400' },
  { key: 'disabled', label: '未配置', color: 'text-slate-500 dark:text-slate-400' },
  { key: 'inconclusive', label: '无唯一结果', color: 'text-amber-700 dark:text-amber-400' },
  { key: 'degraded', label: '降级占比', color: 'text-amber-700 dark:text-amber-400' },
] as const
const selected_hours = ref<number | null>(24)
watch([() => form.from, () => form.to], () => {
  selected_hours.value = null
}, { flush: 'sync' })
function recent(hours: number) {
  const end = new Date()
  end.setSeconds(0, 0)
  form.from = new Date(+ end - hours * 3600000)
  form.to = null
  selected_hours.value = hours
}
const busy = ref(false)
const error = ref('')
const failed_at = ref('')
const query_error = computed(() => error.value && ! failed_at.value)
const opening = ref('')
const records = useTemplateRef('records')
function submit(event: FormSubmitEvent) {
  if (! event.valid || busy.value)
    return
  if (form.from && + form.from >= (form.to?.getTime() ?? Date.now())) {
    failed_at.value = 'time'
    error.value = '开始时间须早于结束时间'
    return
  }
  const { record_id, uuid, user_id } = event.values
  void load(undefined, { record_id, uuid: audit_only.value ? '' : uuid, user_id: full.value ? user_id : '' })
}
type Page = Awaited<ReturnType<typeof admin.list_actions>>
type ListRow = Page['items'][number]
type AuditRow = Extract<ListRow, { kind: 'audit' }>
const page = shallowRef<Page>()
const querying = ref(false)
const audit = shallowRef<AuditRow>()
const detail = shallowRef<Awaited<ReturnType<typeof admin.action_detail>>>()
const previous = shallowRef<AuditRow>()
const dialog_title = computed(() => audit.value ? '受审计查阅详情' : '操作详情')
const back_button = useTemplateRef('backButton')
const audit_fields = useTemplateRef('auditFields')
const resource = shallowRef<Awaited<ReturnType<typeof admin.action_resource>> | 'loading' | 'error' | null>(null)
const applied = shallowRef({ ... blank(), ... empty_ids })
const audited_page = computed(() => !! (applied.value.user_id || applied.value.uuid))
const subject = shallowRef<Awaited<ReturnType<typeof admin.inspect_action>>>()
const updated = ref<Date>()
const index = ref(0)
const page_size = ref(rows_per_page_options[0]!)
const pagination_key = ref(0)
const total = computed(() => audit_only.value
  ? page.value?.audits.reduce((sum, item) => sum + item.count, 0) ?? 0
  : page.value?.summary.reduce((sum, item) => sum + Number(item.admitted) + Number(item.limited), 0) ?? 0)
let generation = 0
let timer: ReturnType<typeof setTimeout> | undefined
function row_key(row: ListRow) {
  return `${row.kind}:${row.id}`
}
function record(type: RecordType, id: string, linked = false) {
  return { type, id, linked }
}
function result_role(action: string) {
  return action === 'auth.register' ? '注册用户' : '登录用户'
}
const audit_sections = computed(() => {
  const d = audit.value
  if (! d)
    return []
  const type = audit_types[d.action]
  const search = d.action === 'search_query' ? d.search : null
  const visible_uuid = search?.expires_at && Date.parse(search.expires_at) > time.value.now_ms
    ? search.masked_uuid
    : null
  const range = search && (search.from ? `${date(search.from)} 至 ${date(search.to)}` : `截至 ${date(search.to)}`)
  const target = Object.entries({
    ... (d.action === 'search_query'
      ? {
          'TSI UUID': search ? visible_uuid ?? '已过期' : '未记录',
          '查询时间范围': range ?? '未记录',
        }
      : {}),
    查询审计编号: d.action === 'search' ? d.search_query_id ? record('audit', d.search_query_id, true) : '未记录' : '',
    目标用户: d.target_user_id ? record('user', d.target_user_id) : '',
    [d.action === 'search' ? '命中操作编号' : '目标操作编号']: d.action_log_id ? record('action', d.action_log_id, true) : '',
    命中数量: d.match_count,
    查阅结果: coded(d.resource_result, audit_results),
  }).filter(([, value]) => value != null && value !== '')
  return [
    { label: `业务信息：${type.label}`, fields: target },
    {
      label: '审计信息',
      fields: Object.entries({
        审计编号: record('audit', d.id),
        查阅人: record('user', d.actor_user_id),
        查阅类型: `${type.label} (${type.code})`,
        查阅时间: date(d.created_at),
        保留至: d.expires_at === null ? '永久保存' : date(d.expires_at),
      }),
    },
  ].filter(section => section.fields.length)
})
const values = computed(() => {
  const d = detail.value
  if (! d)
    return []
  return Object.entries({
    [d.target_user_id ? '大手发力者' : '操作者']: full.value && ! d.result_user_id ? d.actor_user_id ? record('user', d.actor_user_id) : '匿名用户' : '',
    [result_role(d.action)]: full.value && d.result_user_id ? record('user', d.result_user_id) : '',
    操作对象: full.value && d.target_user_id ? record('user', d.target_user_id) : '',
    操作: translate(d.action),
    判定时间: date(d.created_at),
    完成时间: date(d.completed_at),
    结果: translate(d.status),
    原因: d.result_code === 'ok' ? '' : translate(d.result_code),
  }).filter(([, value]) => value)
})
const business = computed(() => {
  const d = detail.value
  if (! d || (d.action !== 'sms.send' && d.action !== 'security.challenge'))
    return []
  return Object.entries({
    用途: translate(d.purpose),
    冷却截止: d.action === 'sms.send' ? date(d.cooldown_until) : '',
  }).filter(([, value]) => value)
})
const technical = computed(() => {
  const d = detail.value
  if (! d)
    return []
  return Object.entries({
    操作编号: record('action', d.id),
    规则版本: d.policy_version,
    是否放行: d.admitted ? '是' : '否',
    识别: translate(d.identification),
    结果码: coded(d.result_code, result_codes) || '—',
    拒绝规则: coded(d.denied_by, rules),
    可重试时间: date(d.retry_at),
    保留至: d.expires_at === null ? '永久保存' : date(d.expires_at),
  }).filter(([, value]) => value)
})
function close() {
  generation ++
  querying.value = false
  clearTimeout(timer)
  busy.value = false
  opening.value = ''
  failed_at.value = ''
  error.value = ''
  audit.value = undefined
  previous.value = undefined
  detail.value = undefined
  resource.value = null
  subject.value = undefined
}
function clear_results() {
  applied.value = { ... blank(), ... empty_ids }
  page.value = undefined
  updated.value = undefined
}
function reset() {
  close()
  observed_rules.clear()
  Object.assign(form, blank())
  recent(24)
  form_key.value ++
  void load()
}
function change_scope(next: Scope) {
  if (! full.value || ! next || scope.value === next)
    return
  scope.value = next
  clear_results()
  index.value = 0
  page_size.value = rows_per_page_options[0]!
  reset()
}
async function request<T>(location: string, run: () => Promise<T>, accept: (value: T) => void) {
  const token = ++ generation
  busy.value = true
  failed_at.value = ''
  error.value = ''
  try {
    const value = await run()
    if (token === generation)
      accept(value)
  }
  catch (e) {
    if (token !== generation)
      return
    const status = get_error_status(e)
    if (status === 401 || status === 403) {
      close()
      clear_results()
      emit('access-denied')
      return
    }
    failed_at.value = location
    if (location === 'inspect')
      error.value = '读取敏感主体失败，请重试'
    else if (location === 'page')
      error.value = '翻页失败，请重试'
    else if (location)
      error.value = status === 404 ? '记录不存在或已过期，请重新查询' : '读取详情失败，请重试'
    else error.value = page.value ? '查询失败，仍显示上次结果，请重试' : '查询操作日志失败，请重试'
  }
  finally {
    if (token === generation) {
      busy.value = false
      querying.value = false
      opening.value = ''
    }
  }
}
function change_page(event: { page: number, rows: number }) {
  // Keep the last confirmed page visible until the request succeeds.
  pagination_key.value ++
  if (busy.value)
    return
  const target = event.rows === page_size.value ? event.page : 0
  void load(target, empty_ids, event.rows)
}

async function load(position?: number, ids = empty_ids, limit = page_size.value) {
  const fresh = position === undefined
  const source = fresh ? { ... form, ... ids } : applied.value
  if (fresh && (applied.value.uuid || applied.value.user_id || ! total.value))
    clear_results()
  querying.value = true
  await request(fresh ? '' : 'page', () => {
    const { uuid, from, to, ... rest } = source
    // A numbered jump must not fetch (and audit) intermediate pages.
    const cursor = position === index.value + 1 && limit === page_size.value ? page.value?.cursor : undefined
    const filters = {
      ... (full.value ? { scope: scope.value } : {}),
      ... Object.fromEntries(Object.entries(rest).filter(([,v]) => v.length)),
      from: from?.toISOString() ?? null, to: to?.toISOString(), limit,
      ... (cursor ? { cursor } : position ? { offset: position * limit } : {}),
    }
    return sensitive.value && app_id && uuid ? admin.search_actions({ ... filters, app: app_id, uuid }) : admin.list_actions(filters)
  }, (data) => {
    page.value = data
    for (const row of data.items) {
      if (row.kind === 'audit' || ! row.denied_by)
        continue
      const { denied_by, action } = row
      if (! observed_rules.has(denied_by))
        observed_rules.set(denied_by, new Set())
      observed_rules.get(denied_by)!.add(action)
    }
    applied.value = { ... source, from: data.from ? new Date(data.from) : null, to: new Date(data.to) }
    page_size.value = limit
    index.value = position ?? 0
    updated.value = new Date()
    if (! fresh)
      void nextTick(() => records.value?.focusHeading())
  })
}
function open(item: ListRow, event: Event) {
  if (busy.value)
    return
  // PrimeVue restores the element focused when the dialog appears, including on WebKit.
  const row = event.currentTarget as HTMLElement
  if (item.kind === 'audit') {
    // Audit rows already carry the metadata. Opening one must not read the
    // underlying action, its sensitive subject or its business resource.
    row.focus({ preventScroll: true })
    audit.value = item
    return
  }
  opening.value = row_key(item)
  void request(opening.value, () => admin.action_detail(item.id), (data) => {
    row.focus({ preventScroll: true })
    resource.value = null
    detail.value = data
  })
}
function follow(target: RecordTarget, row?: AuditRow) {
  if (busy.value || ! full.value)
    return
  const origin = audit.value
  const location = row ? row_key(row) : 'linked'
  if (row)
    opening.value = location
  void request(location, async () => target.type === 'audit' ? admin.audit_detail(target.id) : admin.action_detail(target.id), (data) => {
    previous.value = origin
    if (data.kind === 'audit') {
      audit.value = data
    }
    else {
      audit.value = undefined
      detail.value = data
    }
    if (origin)
      void nextTick(() => back_button.value?.focus())
  })
}
function back() {
  const origin = previous.value
  const type = audit.value ? 'audit' : 'action'
  close()
  audit.value = origin
  void nextTick(() => {
    // A keyed section can move when returning from another audit.
    for (const fields of audit_fields.value ?? [])
      fields.querySelector<HTMLButtonElement>(`[data-target="${type}"]`)?.focus()
  })
}
async function load_resource(record: Awaited<ReturnType<typeof admin.action_detail>>) {
  if (! can_read_decisions.value || record !== detail.value || resource.value === 'loading')
    return
  resource.value = 'loading'
  try {
    const result = await admin.action_resource(record.id)
    if (record === detail.value)
      resource.value = result
  }
  catch (e) {
    if (record !== detail.value)
      return
    const status = get_error_status(e)
    if (status === 401 || status === 403) {
      close()
      clear_results()
      emit('access-denied')
      return
    }
    resource.value = 'error'
  }
}
function inspect(id: string) {
  void request('inspect', () => admin.inspect_action(id), (data) => {
    clearTimeout(timer)
    subject.value = data
    if (data)
      timer = setTimeout(() => { subject.value = null }, Math.max(0, Date.parse(data.expires_at) - Date.now()))
  })
}
async function copy(uuid: string) {
  try {
    await navigator.clipboard.writeText(uuid)
    toast.ok('已复制主体 TSI UUID')
  }
  catch { toast.error('复制失败，请检查剪贴板权限后重试') }
}
watch([() => user.value?.id, sensitive, () => has_permission(user.value, 'admin_access', 'readonly'),
  full, can_read_decisions], () => {
  scope.value = 'action'
  clear_results()
  reset()
}, { flush: 'sync' })
onBeforeUnmount(close)
function initial_query() {
  recent(24)
  return load()
}

// The time window is client-local. Hydrate the empty form, but let a view switch wait for results.
if (import.meta.client) {
  if (useNuxtApp().isHydrating)
    onMounted(initial_query)
  else
    await initial_query()
}
</script>
