import type { ContentAttachment } from '@shared/types/content'
import type { ContentDeleteImpact } from '@shared/types/content-delete-impact'
import type { AttachmentPanelInteraction } from '../../attachments/panel'
import type { CompletionSourceFailure } from '../../stml/editor/completions'
import type { LintListItem } from '../../stml/editor/diagnostics'
import type { UploadEntry } from '../../uploads/admission'
import type { AttachmentUploadPick } from '../../uploads/picks'
import { draft_random_id, DraftUpgradeError } from '@shared/content-draft'
import { story_draft_path, story_edit_path, story_list_path } from '@shared/content/story-path'
import { has_permission } from '@shared/permissions'
import { settings } from '@shared/settings'
import { archiveLintMessage } from '@stupig/stml/lint-codes'
import { storeToRefs } from 'pinia'
import { get_error_status } from '~/composables/useApi'
import { editor_uploads } from '../../attachments/completion'
import { useAttachmentPanel } from '../../attachments/panel'
import { useDraftPage } from '../../drafts/draft-page'
import { editor_messages, editor_status } from '../../editor/editor-messages'
import { useStoryDraftStore } from './draft.store'
import { useStories } from './stories'

interface StoryEditorActions {
  format_for_save?: () => void
  /** Check the publish snapshot synchronously, even while the editor view is catching up. */
  validate: (source: string) => readonly LintListItem[] | null
}

interface StoryEditSessionOptions {
  story_id: number | null
  draft_id?: string
  draft_store: ReturnType<typeof useStoryDraftStore>
  content: ReturnType<typeof useApi>['content']
  user: ReturnType<typeof useAuth>['user']
  editor: StoryEditorActions
  start_uploads: (entries: UploadEntry[]) => Promise<void>
  toast: Pick<ReturnType<typeof useMyToast>, 'ok' | 'error' | 'info'>
  confirm_require: ReturnType<typeof useMyConfirm>['confirm_require']
}

/** Page adapter; the store owns the cloud session, command order and recovery text. */
export function useStoryEditSession(options: StoryEditSessionOptions) {
  const { draft_store: store, content, editor, user } = options
  const page_disposed = ref(false)
  let closing = false
  const editor_session_key = ref(0)
  const access_key = () => JSON.stringify([user.value?.id, has_permission(user.value, 'story_access', 'full')])
  let identity = access_key()
  const configure = () => import.meta.client
    ? store.configure({
        get: content.get_draft, acquire: content.acquire_draft, command: content.command_draft,
      }, () => (! page_disposed.value || closing) && access_key() === identity)
    : - 1
  const owner = ref(configure())
  const owns_page = () => ! page_disposed.value && store.owns_page(owner.value)
  // Synchronous subscription watchers can run before the access watcher.
  // Track the owner even when the identity no longer matches.
  const current = () => ! page_disposed.value && store.owns(owner.value) && access_key() === identity
  const { cloud, phase, source, writable: tab_writable, action_pending: save_pending, unpublished_changes: draft_dirty, recovery, has_recovery } = storeToRefs(store)
  const private_blocked = computed(() => ! has_permission(user.value, 'story_access', 'full'))
  const dismissed_recovery_revision = ref<number>()
  const draft_status = computed(() => editor_status({
    writable: tab_writable.value,
    busy: save_pending.value,
    dirty: store.unconfirmed_changes,
    draft: !! cloud.value && (cloud.value.story_id === null || draft_dirty.value),
    published: !! cloud.value?.story_id,
    recovery: has_recovery.value && phase.value !== 'upgrade',
    inSync: !! cloud.value && dismissed_recovery_revision.value === cloud.value.draft_revision,
    disconnected: phase.value === 'uncertain',
    acquiring: ! save_pending.value && ! tab_writable.value && ! (phase.value === 'readonly' && cloud.value?.occupied),
    publishBlocked: !! store.reference_problem,
    failed: store.unconfirmed_changes && !! store.diagnostic,
    failure: store.diagnostic ? undefined : store.message || (phase.value === 'forbidden' ? '云端草稿不可用' : undefined),
    progress: phase.value === 'releasing' ? '正在保存并让出编辑权……' : ! cloud.value ? '正在连接云端草稿……' : undefined,
  }))
  const draft_diagnostic = computed<LintListItem | undefined>(() => store.diagnostic && { ... store.diagnostic, severity: 'error', source: 'stml' })
  const delete_visible = ref(false)
  const delete_impact = ref<ContentDeleteImpact | null>(null)
  const delete_impact_loading = ref(false)
  const draft_open_error = ref<'failed' | 'forbidden' | 'missing' | 'upgrade' | null>(null)
  const opening_existing = Boolean(options.story_id || options.draft_id)
  let creation_id = ''
  let initial_load: Promise<void> | null = null
  async function load() {
    if (! import.meta.client || ! current() || private_blocked.value
      || (draft_open_error.value && draft_open_error.value !== 'failed')) {
      return
    }
    if (initial_load)
      return initial_load
    const opening_owner = owner.value
    const active = () => opening_owner === owner.value && current()
    initial_load = (async () => {
      if (! opening_existing) {
        creation_id ||= draft_random_id()
        const result = await content.create_draft(creation_id)
        if (active() && result.snapshot)
          await navigateTo(story_draft_path(result.snapshot.id), { replace: true })
      }
      else {
        await store.open(options.draft_id ? { id: options.draft_id } : { story_id: options.story_id! })
      }
      if (active())
        draft_open_error.value = null
    })().catch(async (error: unknown) => {
      if (! active() || cloud.value || (error instanceof Error && error.name === 'AbortError'))
        return
      if (error instanceof DraftUpgradeError) {
        draft_open_error.value = 'upgrade'
        return
      }
      const status = get_error_status(error)
      if (status === 401)
        return
      if (status === 404 && opening_existing) {
        draft_open_error.value = 'missing'
        await navigateTo(story_list_path)
        return
      }
      if (status === 403) {
        draft_open_error.value = 'forbidden'
        return
      }
      if (draft_open_error.value !== 'failed') {
        draft_open_error.value = 'failed'
        options.toast.error(opening_existing ? '云端草稿加载失败，请重试' : '新建草稿失败，请重试')
      }
    }).finally(() => {
      if (owner.value === opening_owner)
        initial_load = null
    })
    return initial_load
  }
  let refresh: () => Promise<void> = async () => {}
  let ready = Promise.resolve()
  if (import.meta.client) {
    ready = useSyncedData(computed(() => current() ? cloud.value?.channel ?? null : null), async () => {
      if (! current() || private_blocked.value)
        return null
      const requester = owner.value
      if (! cloud.value)
        await load()
      if (requester === owner.value && current() && cloud.value)
        await store.cycle()
      return requester === owner.value && current() ? cloud.value?.draft_revision ?? null : null
    }, { immediate: false, server: false, share: false, fetch_without_resource: true, refresh_policy: 'latest',
      query_key: 'draft-keepalive', polling_interval: settings.app.content.draft.keepaliveIntervalMs, on_error: () => {} })
      .then((query) => {
        refresh = query.refresh
        if (current())
          store.set_cycle_trigger(refresh)
      })
  }
  async function retry_draft_open() {
    if (draft_open_error.value === 'failed' && current() && ! private_blocked.value) {
      draft_open_error.value = null
      await refresh()
    }
  }
  let upload_insert_notice_pending = false
  let edit_number = 0
  function has_unconfirmed_changes() {
    return current() && (store.unconfirmed_changes || store.has_recovery)
  }
  function visibility(visible = document.visibilityState === 'visible') {
    if (! current())
      return
    store.set_visible(visible)
    if (upload_insert_notice_pending && store.visible) {
      upload_insert_notice_pending = false
      options.toast.info(editor_messages.insert_failed)
    }
  }
  const page = useDraftPage({
    active: current,
    dirty: has_unconfirmed_changes,
    revision: () => edit_number,
    format_for_save: editor.format_for_save,
    flush: store.flush_changes,
    failed: () => options.toast.error('草稿保存失败，请重试'),
    visibility,
    online: () => refresh(),
    ready() {
      visibility()
      void refresh()
    },
  })
  const { check: before_draft_leave, finish: finish_draft_leave, visible: draft_leave_visible } = page
  watch(access_key, () => {
    if (! owns_page())
      return
    upload_insert_notice_pending = false
    delete_impact_loading.value = false
    delete_impact.value = null
    dismissed_recovery_revision.value = undefined
    identity = access_key()
    owner.value = configure()
    initial_load = null
    creation_id = ''
    draft_open_error.value = null
    store.set_cycle_trigger(refresh)
    if (page.mounted() && ! private_blocked.value) {
      visibility()
      void refresh()
    }
    page.cancel()
    editor_session_key.value ++
    delete_visible.value = false
  }, { flush: 'sync' })
  watch(cloud, (snapshot, previous) => {
    if (! previous || ! owns_page())
      return
    // Only a different writer's lease invalidates an open same-draft interaction.
    if (! snapshot || snapshot.id !== previous.id || (snapshot.lease_epoch !== previous.lease_epoch && ! snapshot.owned))
      editor_session_key.value ++
  }, { flush: 'sync' })
  watch(() => store.reset_generation, () => {
    if (current())
      editor_session_key.value ++
  }, { flush: 'sync' })
  watch([phase, () => store.message], ([state, message]) => {
    if (owns_page() && state === 'forbidden' && message && ! store.removed && ! private_blocked.value)
      draft_open_error.value = 'forbidden'
  }, { flush: 'sync' })
  watch(() => store.removed, (removed) => {
    if (removed && owns_page() && access_key() === identity)
      void navigateTo(story_list_path)
  }, { flush: 'sync' })
  watch(() => cloud.value?.story_id, (id) => {
    if (id && ! options.story_id && current())
      void navigateTo(story_edit_path(id), { replace: true })
  })
  onBeforeUnmount(() => {
    if (current()) {
      closing = true
      store.set_visible(false)
      // Finish the bounded release before clearing the store; no callback can
      // unlock a disposed page, and a replacement session invalidates it.
      const task = store.cycle()
      void task.finally(() => {
        if (store.owns_page(owner.value))
          store.clear()
        closing = false
      }).catch(() => {})
    }
    else if (owns_page()) {
      store.clear()
    }
    page_disposed.value = true
  })
  function validate_publish(text: string) {
    if (! current())
      return false
    const diagnostics = editor.validate(text)
    if (diagnostics === null) {
      options.toast.error('代码编辑器尚未就绪，请稍后再发布')
      return false
    }
    const error = diagnostics.find(item => item.severity === 'error')
    if (error) {
      options.toast.error(error.code ? archiveLintMessage(error) : '请先修正源码中的错误，再发布档案')
      return false
    }
    return current()
  }
  async function perform(kind: 'publish' | 'reset' | 'delete', expected?: number, format = false) {
    if (! current() || ! store.check_writable())
      return
    const operation_owner = owner.value
    if (kind === 'publish' && format)
      editor.format_for_save?.()
    try {
      const completed = await store.action(kind, expected, kind === 'publish' ? validate_publish : undefined)
      if (! current() || operation_owner !== owner.value)
        return
      if (! completed)
        return
      if (kind === 'publish' && ! store.message && cloud.value?.story_id) {
        options.toast.ok('档案已发布')
        if (! options.story_id)
          await navigateTo(story_edit_path(cloud.value.story_id), { replace: true })
      }
    }
    catch (error) {
      if (current() && operation_owner === owner.value && ! (error instanceof DraftUpgradeError))
        options.toast.error(error)
    }
  }
  function on_save_click() {
    return perform('publish', undefined, true)
  }
  let confirm_deletion: (() => boolean) | undefined
  watch([source, () => cloud.value?.draft_revision, tab_writable], () => {
    edit_number ++
    delete_visible.value = false
  }, { flush: 'sync' })
  function confirmation_permit() {
    const serial = edit_number
    const valid = store.capture_write_permit()
    return () => serial === edit_number && valid() && current()
  }
  function confirm_abandon_draft(event: Event) {
    if (! current() || ! cloud.value || ! store.check_writable())
      return
    const revision = cloud.value.draft_revision
    const valid = confirmation_permit()
    options.confirm_require(event, '确定要舍弃草稿吗？', () => {
      if (valid() && cloud.value?.draft_revision === revision)
        void perform('reset', revision)
    })
  }
  async function confirm_delete_story() {
    if (! options.story_id || delete_impact_loading.value || delete_visible.value || ! current() || ! store.check_writable())
      return
    const requester = owner.value
    const can_confirm = confirmation_permit()
    delete_impact_loading.value = true
    try {
      const impact = await content.get_delete_impact({ kind: 'story', id: options.story_id })
      if (current() && can_confirm()) {
        confirm_deletion = can_confirm
        delete_impact.value = impact
        delete_visible.value = true
      }
    }
    catch {
      if (requester === owner.value && current())
        options.toast.error('引用检查失败，请重试后再删除')
    }
    finally {
      if (requester === owner.value && current())
        delete_impact_loading.value = false
    }
  }
  function delete_story_confirmed() {
    if (delete_visible.value && delete_impact.value && confirm_deletion?.())
      void perform('delete')
  }
  const after_save: (() => void)[] = []
  watch(save_pending, (pending) => {
    if (! pending) {
      for (const insert of after_save.splice(0))
        insert()
    }
  }, { flush: 'post' })
  async function upload_picks(picks: AttachmentUploadPick[], insert: ((stml: string, file?: ContentAttachment) => boolean) | null) {
    if (! options.story_id)
      return options.toast.error('请先发布档案，再上传附件')
    const session_owner = owner.value
    const session_key = editor_session_key.value
    const may_insert = store.capture_write_permit()
    await options.start_uploads(editor_uploads(picks, insert, {
      current: () => session_owner === owner.value && current(),
      writable: () => session_key === editor_session_key.value && may_insert(),
      schedule: land => save_pending.value ? after_save.push(land) : land(),
      failed() {
        if (store.visible)
          options.toast.info(editor_messages.insert_failed)
        else
          upload_insert_notice_pending = true
      },
    }))
  }
  function dismiss_recovery() {
    if (has_recovery.value)
      dismissed_recovery_revision.value = cloud.value?.draft_revision
    recovery.value = null
  }
  function restore_recovery() {
    if (store.restore_recovery())
      editor_session_key.value ++
  }
  return { cloud, source, private_blocked, editor_session_key, draft_status, draft_diagnostic,
    set_reference_snapshot: store.set_reference_snapshot, restore_recovery,
    save_pending, tab_writable,
    confirm_abandon_draft,
    on_save_click, confirm_delete_story, delete_visible, delete_impact, delete_impact_loading,
    delete_story_confirmed, upload_picks, can_write_now: store.can_write_now, load, ready, draft_open_error, retry_draft_open, recovery, has_recovery, dismiss_recovery,
    before_draft_leave, draft_leave_visible, finish_draft_leave }
}

interface StoryEditingOptions {
  story_id: number | null
  draft_id?: string
  editor: StoryEditorActions
  attachment_interaction: AttachmentPanelInteraction
}

/** Complete editing-page business entry; callers bind the returned state to UI. */
export function useStoryEditing(options: StoryEditingOptions) {
  const { content } = useApi()
  const { user } = useAuth()
  const toast = useMyToast()
  const { confirm_require } = useMyConfirm()
  const story_query = useStories()
  const draft_store = useStoryDraftStore(options.draft_id ?? options.story_id)
  const attachment_panel = useAttachmentPanel({
    kind: 'story',
    scope: options.story_id ?? 0,
    source: () => draft_store.unconfirmed_changes ? draft_store.source : '',
    reference_source: () => draft_store.source,
    interaction: options.attachment_interaction,
  })
  const session = useStoryEditSession({
    ... options,
    draft_store,
    content,
    user,
    start_uploads: attachment_panel.start,
    toast,
    confirm_require,
  })
  const ready = Promise.all([story_query.ready, attachment_panel.ready, session.ready]).then(() => undefined)
  const stories_completion_failure = computed<CompletionSourceFailure | undefined>(() => {
    if (story_query.error.value && ! story_query.loading.value)
      return story_query.stories.value === null ? 'load' : 'refresh'
  })

  return {
    ... session,
    ready,
    user,
    existing_stories: story_query.stories,
    stories_completion_failure,
    attachment_panel,
  }
}
