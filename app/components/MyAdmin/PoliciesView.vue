<template>
  <div :class="{ 'min-w-0 space-y-8 [overflow-wrap:anywhere]': surface === 'edit' }">
    <MyPolicyCatalog
      v-if="surface === 'list'" :items="list?.items" :busy="requested_page === null || busy"
      :full="full" :pagination="list?.pagination" @change="requested_page = $event"
    />
    <MyPolicyVersions
      v-else-if="surface === 'detail'" :entry-key="key || policy_key || ''" :versions="versions"
      :management="{ identity, labels: row_labels, conflicted, scheduled }"
      :loading="! source_ready && ! load_failed" :failed="load_failed" :updated-at="updated"
    >
      <template #cover="{ version: v }">
        <MyHeightTransition v-if="v?.live && v.version && selected_kind !== 'document'" animate-from-zero>
          <MyAdminPolicyStats
            :key="`${v.id}:${current?.id}`"
            :entry-key="key" :kind="selected_kind" :version="v.version" :historical="v.id !== current?.id"
            :current="stats_version === v.version ? summary : undefined" :failed="failed_stats_version === v.version"
          />
        </MyHeightTransition>
      </template>
    </MyPolicyVersions>
    <section v-else class="space-y-6">
      <MyContentEntryToolbar
        v-if="! source_ready || ! full" label="协议操作" :back-to="`/legal/${key || policy_key}`" back-label="返回协议详情"
      />
      <MyLoadingRegion v-if="! source_ready" :active="! load_failed" label="正在加载协议">
        <MyLoadError v-if="load_failed" :message="key ? '协议正文加载失败' : '暂时无法加载协议'" />
      </MyLoadingRegion>
      <template v-if="full">
        <LazyMyContentLegalEditor
          v-if="item && source_ready" :key="key" ref="policy_editor"
          v-model="source" :kind="selected_kind" :entry-id="item.entry_id" :unsaved="dirty" :readonly="! lease || publishing || locking"
          :history-key="session_key"
          :server-issue="session.diagnostic.value"
          :commands="{ status: draft_status, discard, refresh: refresh_version, publish: scheduled ? undefined : preview, preview: scheduled ? preview : undefined, publishing }"
          :entry-key="key"
          @references="on_reference_snapshot"
        >
          <template #labels>
            <MyContentEntryLabels :labels="[identity, ... policy_draft_labels({ revision, conflicted, restored: version_number(restored_id) })]" />
          </template>
          <template #actions>
            <Button
              v-if="scheduled" size="small" severity="secondary"
              aria-keyshortcuts="Control+Alt+P Meta+Alt+P" title="发布预览 (Ctrl+Alt+P / ⌘⌥P)"
              :disabled="locking || busy || publish_blocked || conflicted" @click="preview"
            >
              <MyIcon name="lucide:columns-2" /> 发布预览
            </Button>
          </template>
          <template #notice>
            <Button v-if="recovery_needed && ! recovery_visible" label="打开恢复区" text size="small" @click="recovery_visible = true" />
          </template>
        </LazyMyContentLegalEditor>
        <MyContentDraftRecovery v-model:visible="recovery_visible" :text="source">
          <template v-if="conflicted">
            <p role="alert" class="text-sm">
              草稿已更新，本地内容已保留。请对比后手动合并。采用最新修订号后将自动保存本地正文并覆盖云端草稿。
            </p>
            <Button type="button" label="采用最新修订号并保留本地文本" fluid size="large" outlined :disabled="! lease || ! editor_ready || locking || busy" @click="merge">
              <template #icon>
                <MyIcon name="lucide:git-merge" />
              </template>
            </Button>
          </template>
        </MyContentDraftRecovery>
      </template>
      <MyAdminSectionCard v-if="merging" title="草稿冲突">
        <details v-if="conflict_version && ! conflict_version.version && current && conflict_version.base_id !== current.id" class="mb-4">
          <summary class="cursor-pointer">
            同时生效的新版本 · v{{ current.version }}
          </summary>
          <pre class="mt-3 max-h-80 overflow-auto whitespace-pre-wrap break-all text-sm">{{ current.source }}</pre>
        </details>
        <div class="grid gap-4 md:grid-cols-2">
          <section v-for="(v, i) in [conflict_version ?? current, { source }]" :key="i" class="card min-w-0 p-4">
            <h3 class="mb-3 font-semibold">
              {{ i ? '本地草稿' : conflict_version ? policy_version_text(conflict_version, conflict_version.id === current?.id) : '当前版' }}
            </h3>
            <template v-if="v">
              <template v-if="'title' in v">
                <p v-if="v.title">
                  {{ v.title }}
                </p>
                <p>{{ v.change_summary }}</p>
              </template>
              <pre class="mt-3 max-h-80 overflow-auto whitespace-pre-wrap break-all text-sm">{{ v.source }}</pre>
            </template>
            <p v-else class="text-sm text-muted-color">
              尚无生效版本
            </p>
          </section>
        </div>
      </MyAdminSectionCard>
      <MyAdminPolicyPublicationPreview
        v-if="full && previewed" :entry-key="key" :kind="selected_kind" :preview="previewed"
        :versions="versions" :publication-note="reason.trim()" :mode="mode" :when="when" :pending="publishing" @close="close_preview"
      >
        <template v-if="surface === 'edit' && previewed.publication_hash">
          <h3 class="text-base font-semibold">
            发布选项
          </h3>
          <Form ref="publish_form" class="grid gap-4" :initial-values="{ reason, mode, when }" :resolver="publish_resolver" :validate-on-value-update="attempted" validate-on-blur @submit="publish">
            <MyFormField
              name="mode" input-id="policy-mode" label="更新性质" as="Select"
              :extra="{ options: modes, optionLabel: 'label', optionValue: 'value', optionDisabled: 'disabled', disabled: busy, onValueChange: (value: UpdateMode) => mode = value }"
            />
            <MyFormField
              name="when" input-id="policy-schedule" label="生效时间" as="TimeField" class="min-w-0" placeholder="立即生效"
              :extra="{ 'disabled': busy, 'onUpdate:modelValue': (value: Date | null) => when = value }"
            />
            <MyFormField
              name="reason" label="发布说明" as="Textarea"
              :extra="{ maxlength: settings.app.content.kinds.legal.changeSummaryMaxLength, rows: 2, disabled: busy, onValueChange: (value: string) => reason = value }"
            />
            <p v-if="dirty">
              请等待自动保存完成后再次预览。
            </p>
            <Button type="submit" label="确认发布" class="w-full" :loading="publishing" :disabled="busy || ! lease || publish_blocked || dirty || conflicted">
              <template #icon>
                <MyIcon name="lucide:send" />
              </template>
            </Button>
          </Form>
        </template>
      </MyAdminPolicyPublicationPreview>
    </section>
    <MyAppUpdateButton v-if="surface === 'edit' && ! source_ready" @refresh="refresh_version" />
    <MyContentEditorLeaveDialog v-if="surface === 'edit'" ref="leave_dialog" :leaving="leave_visible" leave-label="离开编辑页" @finish="finish_leave" />
  </div>
</template>

<script setup lang="ts">
import type { FormInstance, FormSubmitEvent } from '@primevue/forms'
import type { RestoreIntent } from '~/features/content/kinds/legal/draft'
import { Form } from '@primevue/forms'
import { zodResolver } from '@primevue/forms/resolvers/zod'
import { has_permission } from '@shared/permissions'
import { new_policy_stml, policy_publication_reason } from '@shared/policies'
import { settings } from '@shared/settings'
import { policy_directory_resource } from '@shared/types/sync'
import * as z from 'zod'
import { get_error_status } from '~/composables/useApi'
import { policy_poll_seconds } from '~/features/account/policies'
import { usePolicyDraft } from '~/features/content/kinds/legal/draft'
import { policy_draft_labels, policy_identity, policy_version_labels, policy_version_text } from '~/features/content/kinds/legal/policy-labels'
import { random_uuid } from '~/utils/random'

const props = withDefaults(defineProps<{ surface?: 'list' | 'detail' | 'edit', policy_key?: string }>(), { surface: 'list' })
const emit = defineEmits<{ 'access-denied': [] }>()
const { manage_policies: api } = useApi()
const { user } = useAuth()
const full = computed(() => has_permission(user.value, 'policy_access', 'full'))
const toast = useMyToast()
const route = useRoute()
const router = useRouter()
const restore_intent = useState<RestoreIntent | null>('policy-restore-intent', () => null)
type Versions = Awaited<ReturnType<typeof api.versions.query>>
const versions = shallowRef<Versions>([])
const policy_editor = useTemplateRef<{ format_for_save: () => void }>('policy_editor')
const conflict_version = shallowRef<Versions[number]>()
const current = computed(() => versions.value.find(v => v.live))
const list = shallowRef<Awaited<ReturnType<typeof api.list.query>> | null>(null)
const previewed = shallowRef<Awaited<ReturnType<typeof api.preview.mutate>>>()
const summary = shallowRef<Awaited<ReturnType<typeof api.stats.query>>>()
const item = shallowRef<Awaited<ReturnType<typeof api.item.query>>>()
const selected_kind = computed(() => item.value?.kind ?? 'document')
const stats_version = ref<number>()
const failed_stats_version = ref<number>()
const stats_pending = ref(false)
const key = ref('')
type UpdateMode = 'renew' | 'keep' | 'document'
const modes = computed<{ label: string, value: UpdateMode, disabled?: boolean }[]>(() => {
  if (! previewed.value || selected_kind.value === 'document')
    return [{ label: '纯展示', value: 'document' }]
  const { has_base, required } = previewed.value
  let label = '沿用原回答'
  if (required) {
    if (! has_base)
      label += '（首次发布不可用）'
    else
      label += '（适用范围已变更）'
  }
  return [
    { label: '需要重新回答', value: 'renew' },
    { label, value: 'keep', disabled: required },
  ]
})
const mode = ref<UpdateMode>()
const reason = ref('')
const attempted = ref(false)
const publish_form = useTemplateRef<FormInstance>('publish_form')
const valid_schedule = (value: Date | null) => ! value || value.getTime() > Date.now()
const publish_resolver = zodResolver(z.object({
  when: z.date().nullable().refine(valid_schedule, '请选择未来时间，或清除时间以立即生效。'),
  reason: policy_publication_reason,
}))
const when = ref<Date | null>(null)
const schedule_invalid = ref(false)
function check_schedule() {
  const invalid = attempted.value && ! valid_schedule(when.value)
  if (invalid && ! schedule_invalid.value)
    void publish_form.value?.validate('when')
  schedule_invalid.value = invalid
}
watch(when, check_schedule)
const scheduled = computed(() => versions.value.find(v => v.version && ! v.live && ! v.cancelled))
const version_numbers = computed(() => new Map(versions.value.map(v => [v.id, v.version])))
function version_number(id?: string | null) {
  return id ? version_numbers.value.get(id) ?? undefined : undefined
}
function close_preview() {
  conflict_version.value = undefined
  previewed.value = undefined
  mode.value = undefined
}
const busy = ref(false)
const load_failed = ref(false)
let pending_restore: RestoreIntent | null = null
let retry_at = 0
let retry_delay = 5000
function schedule_read_retry() {
  retry_at = Date.now() + retry_delay
  retry_delay = Math.min(retry_delay * 2, 60000)
}
const updated = ref<Date>()
const requested_page = ref<number | null>(null)
const identity = computed(() => policy_identity(selected_kind.value, key.value))
const blank = () => new_policy_stml(selected_kind.value)
const leave_dialog = useTemplateRef<{ refresh_version: () => Promise<void> }>('leave_dialog')
const refresh_version = () => leave_dialog.value?.refresh_version()
let metadata_pending = false
let sequence = 0
let submission = ''
const session = usePolicyDraft({
  api, key, full, busy, versions, blank, format_for_save, editing: props.surface === 'edit',
  invalidate() {
    close_preview()
    submission = ''
  },
  compare: (row) => { conflict_version.value = row },
  denied() {
    reset()
    list.value = null
    emit('access-denied')
  },
  retry: refresh_metadata,
  error: error => toast.error(error),
  warn: message => toast.warn(message),
})
const { source, source_ready, dirty, lease, locking, publishing, editor_ready, publish_blocked,
  draft_status, session_key, revision, draft_id, conflicted, restored_id, base, merge, on_reference_snapshot, refresh_lease } = session
function format_for_save() {
  if (lease.value && ! locking.value && ! publishing.value && ! conflicted.value && ! publish_blocked.value)
    policy_editor.value?.format_for_save()
}
function row_labels(v: Versions[number]) {
  const restored = version_number(v.restored_id)
  return v.version
    ? policy_version_labels(v, v.id === current.value?.id, restored)
    : policy_draft_labels({ revision: v.revision, conflicted: conflicted.value, restored })
}
const merging = computed(() => props.surface === 'edit' && conflicted.value)
const recovery_reason = computed(() => merging.value ? 'conflict' : props.surface === 'edit' && dirty.value && ! lease.value ? 'readonly' : null)
const recovery_needed = computed(() => merging.value || (recovery_reason.value === 'readonly' && ! busy.value && ! locking.value && ! publishing.value))
const recovery_dismissed = ref(false)
watch(recovery_reason, () => {
  recovery_dismissed.value = false
})
const recovery_visible = computed({
  get: () => recovery_needed.value && ! recovery_dismissed.value,
  set: (visible: boolean) => {
    recovery_dismissed.value = ! visible
  },
})
const leave_visible = session.page?.visible ?? ref(false)
const finish_leave = (leave: boolean) => session.page?.finish(leave)
watch(source, () => {
  previewed.value = undefined
  mode.value = undefined
  submission = ''
}, { flush: 'sync' })
watch([when, mode, reason], () => {
  submission = ''
})
function reset(reloading = false) {
  metadata_pending = false
  session.reset(reloading)
  sequence ++
  busy.value = false
  versions.value = []
  key.value = ''
  load_failed.value = false
  retry_at = 0
  conflict_version.value = undefined
  previewed.value = undefined
  summary.value = null
  stats_version.value = undefined
  failed_stats_version.value = undefined
  stats_pending.value = false
  mode.value = undefined
  submission = ''
  item.value = undefined
  when.value = null
  reason.value = ''
}
watch([() => user.value?.id, full, () => props.policy_key], () => {
  requested_page.value = null
  pending_restore = null
  retry_delay = 5000
  reset()
  list.value = null
  updated.value = undefined
  if (! full.value) {
    emit('access-denied')
    return
  }
  void initialize()
}, { flush: 'sync' })
async function run(task: (active: () => boolean) => Promise<void>) {
  if (busy.value)
    return
  const id = ++ sequence
  busy.value = true
  try {
    await task(() => sequence === id)
  }
  catch (e) {
    if (id !== sequence || session.report_upgrade(e))
      return
    if ([401, 403].includes(get_error_status(e) ?? 0)) {
      reset()
      list.value = null
      emit('access-denied')
    }
    else if (! source_ready.value) {
      load_failed.value = true
      if (get_error_status(e) !== 404)
        schedule_read_retry()
    }
    else {
      toast.error(e)
    }
  }
  finally {
    if (id === sequence)
      busy.value = false
  }
}
const draft_channel = computed(() => full.value ? (props.surface === 'list' ? list.value : item.value)?.channel ?? null : null)
const resources = [policy_directory_resource, draft_channel]
const directory = props.surface === 'list'
  ? useSyncedData(resources, () => api.list.query({ page: requested_page.value! }), list, busy, {
      server: false,
      share: false,
      query_key: computed(() => requested_page.value === null ? null : `admin-policies:${requested_page.value}`),
      on_data: (rows) => {
        if (! rows || requested_page.value === null)
          return
        updated.value = new Date()
      },
      on_error: (error) => {
        if (get_error_status(error) === 403) {
          requested_page.value = null
          list.value = null
          updated.value = undefined
          emit('access-denied')
          return
        }
        // A failed page change leaves the visible page subscribed.
        if (list.value)
          requested_page.value = list.value.pagination.page
        toast.error(error)
      },
    })
  : undefined
type Overview = Awaited<ReturnType<typeof api.overview.query>>
// Only the first read crosses hydration. Leases and draft recovery still start
// in the browser, and subsequent refreshes always query the current account.
const initial = useState<{ item: NonNullable<typeof item.value>, overview?: Overview } | null>(
  `policy-initial:${user.value?.id}:${props.surface}:${props.policy_key}`, () => null,
)
function apply_overview(result: Overview) {
  versions.value = result.versions
  item.value = result.item
  summary.value = result.currentStats
  stats_version.value = current.value?.version
  failed_stats_version.value = ! result.currentStats && result.item.kind !== 'document' ? stats_version.value : undefined
  retry_at = 0
  if (failed_stats_version.value)
    schedule_read_retry()
  else
    retry_delay = 5000
}
let stats_request = 0
async function retry_statistics(target: number) {
  if (stats_pending.value || target !== current.value?.version)
    return
  const request = ++ stats_request
  const selected = key.value
  const id = sequence
  retry_at = 0
  stats_pending.value = true
  try {
    const result = await api.stats.query({ key: selected, version: target })
    if (request === stats_request && id === sequence && selected === key.value) {
      retry_delay = 5000
      failed_stats_version.value = undefined
      summary.value = result
      stats_version.value = target
    }
  }
  catch (e) {
    if (id !== sequence || request !== stats_request)
      return
    if ([401, 403].includes(get_error_status(e) ?? 0)) {
      reset()
      list.value = null
      emit('access-denied')
    }
    else {
      failed_stats_version.value = target
      if (props.surface === 'detail')
        schedule_read_retry()
    }
  }
  finally {
    if (request === stats_request)
      stats_pending.value = false
  }
}
async function open(selected: string) {
  if (busy.value)
    return
  const editing = props.surface === 'edit'
  if (editing && restore_intent.value) {
    pending_restore = restore_intent.value
    restore_intent.value = null
  }
  const intent = pending_restore
  // Reloads keep the page's lease. Account, permission and target changes reset it first.
  reset(! key.value || key.value === selected)
  await run(async (active) => {
    if (editing && 'restore' in route.query) {
      const query = { ... route.query }
      delete query.restore
      await router.replace({ path: route.path, query, hash: route.hash })
      if (! active())
        return
    }
    const first = initial.value
    if (editing) {
      const [rows, details] = await Promise.all([api.versions.query({ key: selected }), first?.item ?? api.item.query({ key: selected })])
      if (! active())
        return
      item.value = details
      versions.value = rows
      retry_delay = 5000
    }
    else {
      const result = first?.overview ?? await api.overview.query({ key: selected })
      if (! active())
        return
      apply_overview(result)
    }
    initial.value = null
    pending_restore = null
    key.value = selected
    updated.value = new Date()
    await session.load(intent, user.value?.id)
  })
}
async function preview() {
  const for_publication = ! scheduled.value
  if (locking.value || busy.value || conflicted.value || publish_blocked.value)
    return
  const owner = session.owner()
  if (for_publication) {
    format_for_save()
    if (dirty.value)
      await session.flush()
  }
  if (owner !== session.owner())
    return
  if (for_publication && (! lease.value || dirty.value || ! draft_id.value || scheduled.value || conflicted.value || publish_blocked.value))
    return
  const selected = key.value
  let refresh_required = false
  await run(async (active) => {
    const original = source.value
    session.diagnostic.value = undefined
    const result = await api.preview.mutate({ ... base(), source: original, for_publication }).catch((error) => {
      if (active())
        session.report_diagnostic(error, original)
      refresh_required = for_publication && get_error_status(error) === 409
      throw error
    })
    if (active() && original === source.value && ! publish_blocked.value) {
      if (previewed.value?.publication_hash !== result.publication_hash)
        submission = ''
      previewed.value = result
      attempted.value = false
      check_schedule()
      mode.value = for_publication ? modes.value[0]?.value : undefined
      conflict_version.value = undefined
    }
  })
  if (owner === session.owner() && refresh_required && key.value === selected && full.value && ! dirty.value)
    await open(selected)
}
const { confirm_require } = useMyConfirm()
async function publish(event: FormSubmitEvent) {
  attempted.value = true
  check_schedule()
  if (! event.valid)
    return
  const actor = user.value?.id
  const publication_hash = previewed.value?.publication_hash
  const owner = session.owner()
  if (props.surface !== 'edit' || locking.value || busy.value || ! full.value || ! lease.value || ! draft_id.value || scheduled.value || conflicted.value || publish_blocked.value || ! mode.value || dirty.value || schedule_invalid.value || ! reason.value.trim() || ! publication_hash)
    return
  const input = { ... base(), lease: lease.value, publication_hash, mode: mode.value, reason: reason.value, effective_at: when.value?.toISOString() ?? null }
  const path = router.currentRoute.value.path
  const same_editor = () => owner === session.owner() && key.value === input.key && user.value?.id === actor && full.value && router.currentRoute.value.path === path
  let refresh_required = false
  const original = source.value
  let published = false
  let left = false
  await run(async (active) => {
    try {
      const submission_id = submission ||= random_uuid()
      if (! await session.prepare_publication(input.lease))
        return
      check_schedule()
      // Attachment changes also queue a metadata refresh. Let the locked
      // publication check reject stale previews, so the editor can recover
      // the draft and reason instead of silently swallowing the click.
      if (! active() || ! full.value || dirty.value || locking.value || conflicted.value || publish_blocked.value || scheduled.value || schedule_invalid.value
        || previewed.value?.publication_hash !== publication_hash || draft_id.value !== input.draft_id || revision.value !== input.revision
        || current.value?.id !== (input.base_id ?? undefined) || submission !== submission_id || mode.value !== input.mode
        || reason.value !== input.reason || (when.value?.toISOString() ?? null) !== input.effective_at) {
        return
      }
      await api.publish.mutate({ ... input, submission_id })
    }
    catch (error) {
      if (active())
        session.report_diagnostic(error, original)
      if (active() && get_error_status(error) === 409 && previewed.value?.publication_hash === publication_hash) {
        previewed.value = undefined
        submission = ''
        refresh_required = true
      }
      throw error
    }
    if (! active() || ! same_editor())
      return
    session.confirm_publication()
    published = true
    close_preview()
    toast.ok(input.effective_at ? '已安排发布' : '已发布')
    left = ! await router.replace(`/legal/${input.key}`)
  })
  if (! same_editor() || ! publishing.value)
    return
  if (published) {
    // The revision is already published. A cancelled or failed navigation
    // must reopen the authoritative version before editing can resume.
    if (! left)
      await open(input.key)
    return
  }
  publishing.value = false
  if (document.visibilityState !== 'visible') {
    await refresh_lease('release')
    return
  }
  if (! refresh_required || dirty.value) {
    await refresh_lease('check')
    return
  }
  if (refresh_required && key.value === input.key && full.value && user.value?.id === actor) {
    await open(input.key)
    if (key.value === input.key && draft_id.value === input.draft_id && revision.value === input.revision && full.value && user.value?.id === actor) {
      reason.value = input.reason
      when.value = input.effective_at ? new Date(input.effective_at) : null
    }
  }
}
function discard(event: Event) {
  if (! lease.value)
    return
  const captured = session_key.value
  const serial = session.serial()
  const input = { ... base(), lease: lease.value }
  confirm_require(event, '舍弃当前草稿及本地修改？', async () => {
    if (! full.value || ! lease.value || busy.value || locking.value || conflicted.value
      || session_key.value !== captured || serial !== session.serial() || revision.value !== input.revision || draft_id.value !== input.draft_id) {
      return
    }
    locking.value = true
    const owner = session.owner()
    let left = false
    try {
      await run(async (active) => {
        await api.discardDraft.mutate(input)
        if (! active())
          return
        session.discarded.value = true
        left = ! await router.push(`/legal/${input.key}`)
      })
      if (! left && session.discarded.value && owner === session.owner())
        await open(input.key)
    }
    finally {
      if (session_key.value === captured)
        locking.value = false
    }
  })
}
function initialize() {
  if (props.surface === 'list') {
    if (full.value)
      requested_page.value = 1
    return
  }
  if (props.policy_key)
    return open(props.policy_key)
}
async function refresh_detail(active: () => boolean) {
  const result = await api.overview.query({ key: key.value })
  if (! active())
    return
  const rows = result.versions
  const latest = rows.find(v => ! v.version)
  const live = rows.find(v => v.live)
  const published = live?.id !== current.value?.id
  if (published || scheduled.value?.id !== rows.find(v => v.version && ! v.live && ! v.cancelled)?.id
    || (latest?.id ?? null) !== draft_id.value || (latest?.revision ?? 0) !== revision.value) {
    close_preview()
  }
  apply_overview(result)
  updated.value = new Date()
  conflicted.value = !! latest && latest.base_id !== (live?.id ?? null)
  session.adopt_draft(latest)
}
onMounted(() => {
  void initialize()
})
function online() {
  if (document.visibilityState === 'visible')
    void refresh_metadata()
}
watch([busy, stats_pending], ([pending, loading_stats]) => {
  if (! pending && ! loading_stats && metadata_pending) {
    metadata_pending = false
    void refresh_metadata()
  }
})
async function refresh_metadata() {
  if (! full.value || document.visibilityState !== 'visible')
    return
  if (directory)
    return (await directory).refresh()
  if (busy.value || stats_pending.value) {
    metadata_pending = true
    return
  }
  if (load_failed.value)
    return initialize()
  if (! key.value || ! source_ready.value)
    return
  if (props.surface === 'edit')
    return refresh_lease('metadata')
  await run(refresh_detail)
}
const due = computed(() => {
  const dates = props.surface === 'list' ? list.value?.items.map(row => row.scheduled) ?? [] : [scheduled.value?.effective_at]
  return Math.min(... dates.filter(Boolean).map(date => Date.parse(date!)))
})
let checked = 0
let elapsed = 0
const heartbeat = useIntervalFn(() => {
  check_schedule()
  if (document.visibilityState !== 'visible' || busy.value || locking.value)
    return
  if (load_failed.value) {
    if (retry_at && Date.now() >= retry_at)
      void refresh_metadata()
    return
  }
  if (failed_stats_version.value && retry_at && Date.now() >= retry_at) {
    void retry_statistics(failed_stats_version.value)
    return
  }
  elapsed ++
  if ((Date.now() >= due.value && checked !== due.value) || elapsed % policy_poll_seconds === 0) {
    checked = due.value
    void refresh_metadata()
  }
}, 1000, { immediate: false })
if (import.meta.client && ! directory) {
  // open() owns the first read and lease handoff. As in the story editor,
  // changing the private channel should only update the subscriptions.
  void useSyncedData(resources, refresh_metadata, {
    server: false, immediate: false, share: false, retry_on_error: false,
    query_key: computed(() => full.value ? `admin-policy:${user.value?.id}:${props.policy_key}` : null),
  })
}
onMounted(() => {
  heartbeat.resume()
  if (props.surface !== 'edit') {
    document.addEventListener('visibilitychange', online)
    window.addEventListener('online', online)
  }
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', online)
  window.removeEventListener('online', online)
})
if (session.page) {
  const guard = session.page
  const path = route.path
  onScopeDispose(router.afterEach((_to, from, failure) => {
    if (failure && from.path === path && ! publishing.value)
      void session.cancelExit()
  }))
  onScopeDispose(router.onError((_error, _to, from) => {
    if (from.path === path && ! publishing.value)
      void session.cancelExit()
  }))
  onScopeDispose(router.beforeEach((to, from) => {
    if (from.path === path && to.path !== path)
      return guard.check()
  }))
}
onScopeDispose(() => {
  sequence ++
})
if (props.policy_key && props.surface !== 'list') {
  if (import.meta.server && full.value) {
    useResponseHeader('Cache-Control').value = 'private, no-store'
    const input = { key: props.policy_key }
    // A failed prefetch leaves the normal client retry and error UI in charge.
    if (props.surface === 'edit') {
      const details = await api.item.query(input).catch(() => null)
      if (details)
        initial.value = { item: details }
    }
    else {
      const overview = await api.overview.query(input).catch(() => null)
      if (overview)
        initial.value = { item: overview.item, overview }
    }
  }
  useBreadcrumbTitle(() => item.value?.title ?? initial.value?.item.title)
}
</script>
