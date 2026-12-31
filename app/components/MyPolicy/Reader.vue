<template>
  <MyPolicyCatalog v-if="! key" :items="catalog" :busy="status === 'pending'" />
  <MyPolicyVersions
    v-else-if="! version" :entry-key="key" :versions="versions" :loading="status === 'pending' && ! versions"
    :failed="failed" :missing="missing" :updated-at="data?.updated"
  />
  <article v-else class="break-words pb-12 pt-8">
    <MyContentEntryToolbar label="协议操作" :back-to="`/legal/${key}`" back-label="返回版本列表">
      <Button v-if="body && full" label="恢复为新草稿" size="small" severity="secondary" :loading="loading" @click="restore">
        <template #icon>
          <MyIcon name="lucide:history" />
        </template>
      </Button>
      <MyAdminPolicySchedule
        v-if="full && body?.state === 'scheduled'" :entry-key="key" :version-id="body.id" @cancelled="refresh()"
      />
    </MyContentEntryToolbar>
    <MyLoadingRegion :active="status === 'pending' && ! body" label="正在加载协议">
      <div v-if="body">
        <MyContentEntryHeader
          :title="body.title" :desc="body.description"
          :date="`${body.state === 'cancelled' ? '原定 ' : ''}${relative_time_format(body.effective_at, time_context)} 生效`"
        >
          <template #labels>
            <MyContentEntryLabels :labels="policy_body_labels(body, full)" />
          </template>
          <template #secondary-labels>
            <Transition
              v-if="user && center && ! restricted && body.kind !== 'document'" mode="out-in"
              enter-active-class="motion-safe:transition-opacity motion-safe:duration-200" enter-from-class="opacity-0"
              leave-active-class="motion-safe:transition-opacity motion-safe:duration-150" leave-to-class="opacity-0"
              @before-leave="element => element.setAttribute('inert', '')"
            >
              <div v-if="answer_loading" role="status" class="flex min-h-10 items-center gap-2 text-sm text-muted-color">
                <MyIcon name="lucide:loader-circle" class="motion-safe:animate-spin" aria-hidden="true" />
                正在加载我的回答
              </div>
              <MyPolicyActions
                v-else-if="actionable" :key="actionable.id"
                :account="user.id" :item="actionable" :choices="center.choices"
              />
              <MyContentEntryLabels v-else-if="answer_labels.length" class="justify-end" :labels="answer_labels" />
            </Transition>
          </template>
        </MyContentEntryHeader>
        <MyDivider class="mt-12" label="正文" icon="lucide:file-text" />
        <MyHeightSection tag="section" class="mt-6">
          <MyContentAttachmentPolicyBody :view="{ nodes: body.nodes }" :directory="body.directory" />
        </MyHeightSection>
      </div>
      <p v-else-if="missing" class="py-8 text-center text-muted-color" role="status">
        暂无可公开的版本
      </p>
      <MyLoadError v-else-if="failed" class="my-6" message="暂时无法加载协议" />
    </MyLoadingRegion>
  </article>
</template>

<script setup lang="ts">
import type { RestoreIntent } from '~/features/content/kinds/legal/draft'
import { policy_directory_resource } from '@shared/types/sync'
import { get_error_status } from '~/composables/useApi'
import { policy_poll_seconds } from '~/features/account/policies'
import { usePolicyCenter } from '~/features/account/policy-center'
import { policy_body_labels } from '~/features/content/kinds/legal/policy-labels'

const props = defineProps<{ entryKey?: string, version?: string, full: boolean }>()
const { entryKey: key, version, full } = props
const time_context = useDisplayTimeContext()
const { user } = useAuth()
const { policies, manage_policies } = useApi()
const loading = ref(false)
const intent = useState<RestoreIntent | null>('policy-restore-intent', () => null)
const { confirm_require } = useMyConfirm()
const toast = useMyToast()
const router = useRouter()
const route = useRoute()
const { data, error, status, refresh } = await useAsyncData(`legal:${route.path}:${full ? user.value?.id : 'public'}`, async () => {
  if (! key)
    return { catalog: await policies.listPublic.query() }
  if (! version)
    return { versions: await policies.versions.query({ key }), updated: new Date() }
  const input = { key, version: version === 'latest' ? undefined : Number(version) }
  const body = full ? await manage_policies.getVersion.query(input) : await policies.getPublic.query(input)
  return { body }
})
const versions = computed(() => data.value?.versions)
const body = computed(() => data.value?.body)
if (key)
  useBreadcrumbTitle(() => versions.value?.[0]?.title ?? body.value?.current_title)
const restricted = computed(() => body.value?.state === 'scheduled' || body.value?.state === 'cancelled')
const center = usePolicyCenter()
const current = computed(() => center?.current.value)
const actionable = computed(() => {
  const item = current.value
  const edition = body.value
  if (! item || ! edition || restricted.value || edition.version !== edition.current)
    return null
  if (item.kind === 'notice' && ! item.pending)
    return null
  return item.id === edition.id && item.content_hash === edition.content_hash ? item : null
})
const answer_loading = computed(() => {
  if (! center || center.choices.failed.value)
    return false
  if (center.choices.data.value?.user_id !== user.value?.id)
    return true
  return !! current.value?.previous && body.value?.version !== current.value.version && ! center.decisions.value && ! center.failed.value
})
const answer_labels = computed(() => body.value && center ? center.labels(body.value.key, body.value.version) : [])
async function restore(event: Event) {
  const actor = user.value?.id
  const id = body.value?.id
  const target = event.currentTarget as HTMLElement
  if (! key || ! actor || ! id || ! props.full || loading.value)
    return
  loading.value = true
  const active = () => target.isConnected && actor === user.value?.id && props.full && id === body.value?.id
  try {
    const rows = await manage_policies.versions.query({ key })
    if (! active())
      return
    const draft = rows.find(v => ! v.version)
    const live = rows.find(v => v.live)
    const message = draft ? '将此版复制为新草稿并替换当前草稿？' : '将此版复制为新草稿？'
    confirm_require(event, message, async () => {
      if (! active())
        return
      intent.value = { actor, key, id, draft_id: draft?.id ?? null, revision: draft?.revision ?? 0, base_id: live?.id ?? null }
      const pending = intent.value
      const path = `/legal/${key}/edit`
      try {
        await router.push(path)
      }
      catch (error) {
        toast.error(error)
      }
      finally {
        if (intent.value === pending && router.currentRoute.value.path !== path)
          intent.value = null
      }
    }, { target })
  }
  catch (error) {
    toast.error(error)
  }
  finally {
    loading.value = false
  }
}
const catalog = computed(() => data.value?.catalog)
const failed = computed(() => !! error.value)
const missing = computed(() => get_error_status(error.value) === 404)
if (import.meta.server && error.value)
  setResponseStatus(missing.value ? 404 : 503)
useHead({ title: () => body.value?.title ?? '协议与政策' })
const sync = useDataSync()
let unsubscribe: (() => void) | undefined
function revalidate() {
  if (document.visibilityState === 'visible')
    void refresh()
}
if (import.meta.client) {
  if (! version || version === 'latest') {
    useIntervalFn(() => {
      if (! missing.value && status.value !== 'pending')
        revalidate()
    }, policy_poll_seconds * 1000)
  }
  watch(() => current.value?.id, (id, previous) => {
    if (version && id && (previous || body.value?.current !== current.value?.version))
      revalidate()
  })
  let delay = 5000
  watch(status, (state, _, cleanup) => {
    if (state === 'success')
      delay = 5000
    if (state !== 'error' || missing.value)
      return
    const timer = setTimeout(revalidate, delay)
    delay = Math.min(delay * 2, 60000)
    cleanup(() => clearTimeout(timer))
  }, { immediate: true })
}
onMounted(() => {
  window.addEventListener('online', revalidate)
  document.addEventListener('visibilitychange', revalidate)
  unsubscribe = sync.subscribe(policy_directory_resource, () => refresh())
})
onUnmounted(() => {
  unsubscribe?.()
  window.removeEventListener('online', revalidate)
  document.removeEventListener('visibilitychange', revalidate)
})
</script>
