import type { DraftLease } from '@shared/types/content-draft'
import type { ReferenceEditorSnapshot } from '@stupig/stml/reference-editor'
import type { SaveOutcome } from '../../drafts/draft-session'
import { parse_public_api_error } from '@shared/api-error'
import { DraftUpgradeError, new_draft_identity } from '@shared/content-draft'
import { settings } from '@shared/settings'
import { get_error_status } from '~/composables/useApi'
import { editor_status } from '~/features/content/editor/editor-messages'
import { flush_draft_before_leaving } from '../../drafts/draft-leave'
import { protect_draft, useDraftPage } from '../../drafts/draft-page'
import { draft_scheduler, needs_confirmation } from '../../drafts/draft-session'

type Api = ReturnType<typeof useApi>['manage_policies']
type Versions = Awaited<ReturnType<Api['versions']['query']>>
type Version = Versions[number]
type DraftBaseline = Pick<Version, 'id' | 'revision' | 'restored_id'>

// save_draft allocates a new draft after every revision, including scheduled
// and cancelled versions. Missing revision data must not prove a first write.
function next_revision(rows: Versions) {
  let highest = 0
  for (const row of rows) {
    if (! Number.isSafeInteger(row.revision) || row.revision < 0)
      return undefined
    highest = Math.max(highest, row.revision)
  }
  return highest + 1
}

interface UnconfirmedSave {
  draft_id: string | null
  base_id: string | null
  expected_revision: number | undefined
  source: string
  expected_restored_id: string | null
}

export interface RestoreIntent {
  actor: number
  key: string
  id: string
  draft_id: string | null
  revision: number
  base_id: string | null
}

export function usePolicyDraft(options: {
  api: Api
  editing: boolean
  key: Ref<string>
  full: Ref<boolean>
  busy: Ref<boolean>
  versions: Ref<Versions>
  blank: () => string
  format_for_save: () => void
  invalidate: () => void
  compare: (version?: Version) => void
  denied: () => void
  retry: () => Promise<unknown>
  error: (error: unknown) => void
  warn: (message: string) => void
}) {
  const { api, key, full, busy, versions, blank, editing } = options
  let save_attempt = 0
  let conflict_retry: string | undefined
  const current = computed(() => versions.value.find(v => v.live))
  // saveDraft returns the new revision before the versions list is refreshed.
  const baseline = shallowRef<DraftBaseline>()
  const revision = computed(() => baseline.value?.revision ?? 0)
  const draft_id = computed(() => baseline.value?.id ?? null)
  function adopt_draft(draft?: DraftBaseline) {
    baseline.value = draft && { id: draft.id, revision: draft.revision, restored_id: draft.restored_id ?? null }
  }
  const lease = shallowRef<DraftLease>()
  let edit_identity: Omit<DraftLease, 'epoch'> | undefined
  let lease_generation = 0
  let lease_queue = Promise.resolve()
  let leaving = false
  let may_own = false
  let handoff_retry: ReturnType<typeof setTimeout> | undefined
  const conflicted = ref(false)
  const rebase_from = ref<string | null>()
  const source = ref(blank())
  const rejected_source = ref<string>()
  const publishing = ref(false)
  const lease_failed = ref(false)
  const upgrade = shallowRef<DraftUpgradeError>()
  const source_ready = ref(false)
  const discarded = ref(false)
  // Undefined until the editor has loaded the source. Diagnostics only gate publication.
  const reference_problem = shallowRef<ReferenceEditorSnapshot['problem']>()
  const editor_ready = computed(() => source_ready.value && reference_problem.value !== undefined)
  const publish_blocked = computed(() => !! upgrade.value || ! editor_ready.value || !! reference_problem.value)
  const restored_from = ref<string>()
  const saved = ref<string>()
  const session_key = ref(0)
  const locking = ref(false)
  const sending = ref(false)
  // A timeout can hide a committed B even after the author typed A again.
  const uncertain = shallowRef<UnconfirmedSave>()
  let lifetime = 0
  let local_edit = 0
  const diagnostic = shallowRef<{ from: number, message: string }>()
  function report_diagnostic(error: unknown, text: string) {
    if (! (error instanceof Error))
      return false
    const { code, details } = error as Error & { code?: unknown, details?: unknown }
    const data = parse_public_api_error({ code, details })
    if (data?.code !== 'STML_DIAGNOSTIC')
      return false
    if (text === source.value)
      diagnostic.value = { from: data.details.from, message: error.message }
    return true
  }
  watch(source, () => {
    diagnostic.value = undefined
    conflict_retry = undefined
    rejected_source.value = undefined
    local_edit ++
  }, { flush: 'sync' })
  watch(() => lease.value?.epoch, () => {
    session_key.value ++
  }, { flush: 'sync' })
  const dirty = computed(() => source_ready.value && ! discarded.value && needs_confirmation(source.value, saved.value,
    sending.value || uncertain.value !== undefined, !! restored_from.value))
  const draft_status = computed(() => editor_status({
    writable: !! lease.value && ! publishing.value && ! locking.value,
    busy: busy.value,
    dirty: dirty.value,
    draft: !! draft_id.value,
    published: !! current.value,
    acquiring: locking.value || (busy.value && ! lease.value && ! publishing.value),
    disconnected: lease_failed.value,
    conflict: conflicted.value && ! upgrade.value,
    failure: upgrade.value?.notice(dirty.value),
    failed: rejected_source.value !== undefined,
    publishBlocked: publish_blocked.value,
    requireDraft: true,
  }))
  const timeout = settings.app.content.draft.requestTimeoutMs
  let hiding = false
  const scheduler = draft_scheduler<SaveOutcome>({
    dirty: () => dirty.value,
    allowed: forced => editing && full.value && !! key.value && !! lease.value && ! busy.value
      && ! publishing.value && ! uncertain.value && ! conflicted.value && editor_ready.value && source.value !== rejected_source.value
      && (forced ? ! locking.value || hiding : ! locking.value && document.visibilityState === 'visible'),
    advance: save,
    outcome: outcome => outcome,
  })
  let transitioning = 0
  let disposed = false
  watch([source, busy, editor_ready, () => lease.value?.epoch, locking, restored_from, conflicted], scheduler.schedule)

  function report_upgrade(error: unknown) {
    if (! (error instanceof DraftUpgradeError))
      return false
    // The server rejected the editor contract. Keep the text for copying without retrying.
    upgrade.value = error
    clearTimeout(handoff_retry)
    lease_generation ++
    may_own = false
    edit_identity = undefined
    lease.value = undefined
    lease_failed.value = false
    locking.value = false
    publishing.value = false
    options.invalidate()
    return true
  }

  const page = editing
    ? useDraftPage({
        active: () => ! disposed && full.value,
        dirty: () => dirty.value,
        revision: () => local_edit,
        format_for_save: options.format_for_save,
        flush: scheduler.flush,
        visibility, online, beforeExit,
      })
    : undefined

  function reset(reloading = false) {
    clearTimeout(handoff_retry)
    leaving = false
    if (! reloading && may_own && edit_identity && key.value) {
      // Unmount can interrupt acquisition before its receipt, or bypass the
      // route guard entirely. Release only the retiring page's identity.
      const input = { key: key.value, ... edit_identity, release: true }
      void lease_queue.then(() => api.editLease.mutate(input)).catch(() => {})
      may_own = false
    }
    diagnostic.value = undefined
    page?.cancel()
    scheduler.reset()
    if (! reloading)
      edit_identity = undefined
    conflict_retry = undefined
    hiding = false
    transitioning ++
    lifetime ++
    session_key.value ++
    sending.value = false
    uncertain.value = undefined
    locking.value = false
    publishing.value = false
    lease_failed.value = false
    upgrade.value = undefined
    source.value = blank()
    rejected_source.value = undefined
    source_ready.value = false
    discarded.value = false
    reference_problem.value = undefined
    restored_from.value = undefined
    saved.value = ''
    conflicted.value = false
    rebase_from.value = undefined
    adopt_draft()
    lease.value = undefined
    lease_generation ++
  }

  async function load(intent: RestoreIntent | null, actor?: number) {
    const owner = lifetime
    const selected = key.value
    const draft = versions.value.find(v => ! v.version)
    const live = current.value
    let text: string | undefined
    let restored: string | undefined
    if (editing && intent && intent.key === selected && intent.actor === actor) {
      if (intent.draft_id !== (draft?.id ?? null) || intent.revision !== (draft?.revision ?? 0) || intent.base_id !== (live?.id ?? null)
        || ! versions.value.some(row => row.id === intent.id && row.version != null)) {
        options.warn('协议或草稿已经变化，请回到详情页重新确认恢复。')
      }
      else {
        try {
          text = await api.authoredSource.query({ key: selected, id: intent.id })
          restored = intent.id
        }
        catch (error) {
          if (owner !== lifetime)
            return
          if ([401, 403].includes(get_error_status(error) ?? 0))
            throw error
          options.error(error)
        }
      }
    }
    text ??= editing && live && ! draft ? await api.authoredSource.query({ key: selected, id: live.id }) : draft?.source ?? live?.source ?? blank()
    if (owner !== lifetime)
      return
    adopt_draft(draft)
    conflicted.value = !! draft && draft.base_id !== (current.value?.id ?? null)
    if (editing && conflicted.value)
      options.compare(current.value)
    source.value = text
    saved.value = restored ? draft?.source ?? live?.source ?? '' : text
    restored_from.value = restored
    source_ready.value = true
    if (editing)
      return refresh_lease('handoff')
  }
  function base() {
    return { key: key.value, revision: revision.value, draft_id: draft_id.value, base_id: current.value?.id ?? null, lease: lease.value }
  }

  function confirm(text: string, result: DraftBaseline) {
    adopt_draft(result)
    rebase_from.value = undefined
    restored_from.value = undefined
    rejected_source.value = undefined
    saved.value = text
    conflict_retry = undefined
    uncertain.value = undefined
  }

  function conflict_key(epoch: number) {
    return JSON.stringify([draft_id.value, revision.value, epoch])
  }

  async function save(): Promise<SaveOutcome> {
    const owner = lifetime
    const text = source.value
    if (! lease.value)
      return 'blocked'
    const input = { ... base(), lease: lease.value, source: text, rebase_from: rebase_from.value, restored_from: restored_from.value }
    const expected_revision = input.draft_id === null ? next_revision(versions.value) : input.revision + 1
    // Ordinary saves inherit the recorded origin without requesting a restore.
    const expected_restored_id = input.restored_from ?? baseline.value?.restored_id ?? null
    save_attempt ++
    sending.value = true
    busy.value = true
    try {
      scheduler.started()
      const result = await api.saveDraft.mutate(input)
      if (owner !== lifetime)
        return 'blocked'
      confirm(text, { ... result, restored_id: expected_restored_id })
      return 'confirmed'
    }
    catch (error) {
      if (owner !== lifetime || report_upgrade(error))
        return 'blocked'
      const status = get_error_status(error)
      if (status === 401 || status === 403) {
        options.denied()
        return 'blocked'
      }
      if (! report_diagnostic(error, text))
        options.error(error)
      if (status === 400 || status === 422) {
        if (text === source.value)
          rejected_source.value = text
        return 'rejected'
      }
      // A heartbeat started before this failure cannot restore write access.
      lease_generation ++
      lease.value = undefined
      lease_failed.value = true
      if (status === 409) {
        sending.value = false
        await refresh_lease('check')
        // A second refusal on the same lease and revision needs new input or authority.
        const renewed = base().lease
        if (owner === lifetime && ! conflicted.value && renewed && text === source.value) {
          const retry = conflict_key(renewed.epoch)
          if (retry === conflict_retry)
            rejected_source.value = text
          conflict_retry = retry
        }
      }
      else {
        uncertain.value = { draft_id: input.draft_id, base_id: input.base_id, expected_revision, source: text, expected_restored_id }
      }
      return 'resync'
    }
    finally {
      if (owner === lifetime) {
        busy.value = false
        sending.value = false
      }
    }
  }
  function merge() {
    if (! lease.value || locking.value || busy.value || ! conflicted.value || ! editor_ready.value)
      return
    conflict_retry = undefined
    uncertain.value = undefined
    const draft = versions.value.find(v => ! v.version)
    adopt_draft(draft)
    rebase_from.value = draft?.base_id
    conflicted.value = false
    options.invalidate()
    rejected_source.value = undefined
    saved.value = undefined
  }
  function on_reference_snapshot(snapshot: ReferenceEditorSnapshot) {
    reference_problem.value = snapshot.problem
    if (snapshot.problem)
      options.invalidate()
  }

  // A different revision that happens to contain the same text is insufficient
  // evidence if it belongs to a replacement draft or skipped other writes.
  async function reconcile(active: () => boolean) {
    const rows = await api.versions.query({ key: key.value })
    if (! active())
      return
    const latest = rows.find(v => ! v.version)
    const live = rows.find(v => v.live)
    let changed = (latest?.id ?? null) !== draft_id.value || (latest?.revision ?? 0) !== revision.value
      || (latest?.restored_id ?? null) !== (baseline.value?.restored_id ?? null)
    const published = live?.id !== current.value?.id
    const stale = !! latest && latest.base_id !== (live?.id ?? null)
    const rescheduled = versions.value.find(v => v.version && ! v.live && ! v.cancelled)?.id !== rows.find(v => v.version && ! v.live && ! v.cancelled)?.id

    const loaded = ! dirty.value && ! latest && live && (changed || published)
      ? await api.authoredSource.query({ key: key.value, id: live.id })
      : latest?.source ?? blank()
    if (! active())
      return
    versions.value = rows
    if (changed || published || rescheduled)
      options.invalidate()

    const sent = uncertain.value
    if (sent && ! conflicted.value) {
      const same_base = sent.base_id === (live?.id ?? null)
      if (same_base && latest && (sent.draft_id === null || latest.id === sent.draft_id)
        && sent.expected_revision !== undefined && latest.revision === sent.expected_revision
        && latest.base_id === sent.base_id && latest.source === sent.source
        && (latest.restored_id ?? null) === sent.expected_restored_id) {
        confirm(latest.source, latest)
        changed = false
      }
      else if (same_base && ! changed && sent.expected_revision !== undefined && (sent.draft_id !== null || next_revision(rows) === sent.expected_revision)) {
        uncertain.value = undefined
      }
      else {
        changed = true
      }
    }
    if (! changed && ! published)
      return
    if (! dirty.value) {
      session_key.value ++
      adopt_draft(latest)
      source.value = loaded
      saved.value = loaded
      rebase_from.value = undefined
      rejected_source.value = undefined
    }
    conflicted.value = dirty.value || stale
    if (conflicted.value)
      options.compare(changed && latest ? latest : live)
  }

  function refresh_lease(action: 'heartbeat' | 'handoff' | 'release' | 'check' | 'metadata' = 'heartbeat') {
    const release = action === 'release'
    const generation = lifetime
    // The browser can cancel a pending renewal on pagehide. Once the final save
    // has drained, send the keepalive release before the page stops running.
    const immediate = release && hiding && !! lease.value
    if (immediate)
      lease_generation ++
    const id = lease_generation
    const active = () => id === lease_generation && generation === lifetime
    async function run() {
      if (! active() || upgrade.value || (! release && (leaving || hiding || discarded.value || document.visibilityState !== 'visible')) || publishing.value || ! full.value || ! source_ready.value || ! key.value || (release && ! edit_identity) || ! editing)
        return
      async function check_revision() {
        if (sending.value)
          return false
        const attempt = save_attempt
        const current_attempt = () => active() && attempt === save_attempt
        await reconcile(current_attempt)
        return current_attempt()
      }
      const previous = lease.value
      let acquired = false
      if (release)
        lease.value = undefined
      try {
        // Metadata invalidation is read-only for observers. Only the normal
        // handoff and heartbeat may claim a newly available lease.
        if (action === 'metadata' && ! previous) {
          await check_revision()
          return
        }
        clearTimeout(handoff_retry)
        const identity = edit_identity ??= new_draft_identity()
        if (! release)
          may_own = true
        const result = await api.editLease.mutate({
          key: key.value, ... identity, release,
          ... (! release && previous ? { renew_epoch: previous.epoch } : {}),
        })
        if (! active())
          return
        acquired = ! release && result.owned
        may_own = acquired
        if (! release && (action !== 'heartbeat' || uncertain.value || previous?.epoch !== result.epoch || ! result.owned)) {
          if (! result.owned || previous?.epoch !== result.epoch)
            lease.value = undefined
          if (! await check_revision())
            return
        }
        if (! active())
          return
        if (! release && result.owned && conflict_retry && conflict_retry !== conflict_key(result.epoch)) {
          conflict_retry = undefined
          rejected_source.value = undefined
        }
        lease_failed.value = false
        lease.value = ! release && result.owned ? { ... identity, epoch: result.epoch } : undefined
        // A replacement page can reach the server just before the previous
        // page's release. Retry once promptly, then use the normal heartbeat.
        if (action === 'handoff' && ! result.owned && ! leaving && ! hiding)
          handoff_retry = setTimeout(() => void refresh_lease(), 1000)
      }
      catch (e) {
        if (! active() || report_upgrade(e))
          return
        if (acquired && edit_identity) {
          await api.editLease.mutate({ key: key.value, ... edit_identity, release: true }).catch(() => {})
          if (! active())
            return
        }
        const notify = ! lease_failed.value
        lease_failed.value = true
        lease.value = undefined
        if ([401, 403].includes(get_error_status(e) ?? 0)) {
          options.denied()
        }
        else if (! release && notify) {
          options.error(e)
        }
      }
    }
    const task = immediate ? run() : lease_queue.then(run)
    lease_queue = task.catch(() => {})
    return task
  }

  async function prepare_publication(expected: DraftLease) {
    const owner = lifetime
    publishing.value = true
    // Finish any in-flight renewal before checking the preview one last time.
    await lease_queue
    const held = lease.value
    return owner === lifetime && ! leaving && ! hiding && held?.epoch === expected.epoch
      && held.page_id === expected.page_id && held.token === expected.token
  }

  function confirm_publication() {
    // Publication has already released this lease atomically on the server.
    may_own = false
    edit_identity = undefined
    lease.value = undefined
    lease_generation ++
  }

  async function visibility(visible: boolean) {
    if (leaving)
      return
    if (! source_ready.value) {
      if (visible)
        await options.retry()
      return
    }
    const id = ++ transitioning
    hiding = ! visible
    locking.value = true
    if (visible) {
      await scheduler.pending()
      if (id !== transitioning)
        return
      await refresh_lease('handoff')
      if (id === transitioning)
        locking.value = false
    }
    else {
      if (dirty.value)
        await flush_draft_before_leaving(scheduler.flush, timeout)
      if (id === transitioning)
        await refresh_lease('release')
    }
  }
  function online() {
    return visibility(document.visibilityState === 'visible')
  }
  async function beforeExit() {
    const owner = lifetime
    // Keep all acquisition paths paused while the destination is loading.
    leaving = true
    transitioning ++
    clearTimeout(handoff_retry)
    locking.value = true
    lease.value = undefined
    await flush_draft_before_leaving(() => refresh_lease('release'), timeout)
    if (owner !== lifetime)
      return false
    locking.value = false
    return true
  }
  function cancelExit() {
    if (! leaving)
      return
    leaving = false
    return online()
  }

  if (editing) {
    // Save requests do not renew the policy lease. Keep its clock independent of input.
    const heartbeat = useIntervalFn(() => {
      if (! locking.value && ! publishing.value && source_ready.value)
        void refresh_lease()
    }, settings.app.content.draft.keepaliveIntervalMs, { immediate: false })
    onMounted(heartbeat.resume)
    protect_draft({
      flush: scheduler.flush,
      dirty: () => dirty.value,
      recovery: () => conflicted.value && dirty.value,
      busy: () => busy.value || publishing.value || locking.value || sending.value,
    })
  }
  onScopeDispose(() => {
    disposed = true
    reset()
  })
  return {
    // Keep the lease for the normal exit guard, but never flush discarded text.
    discarded,
    restored_id: computed(() => restored_from.value ?? baseline.value?.restored_id),
    source, source_ready, dirty, lease, locking, publishing, editor_ready, publish_blocked,
    draft_status, session_key, revision, draft_id, conflicted, base, reset, load, adopt_draft, merge, on_reference_snapshot,
    refresh_lease, prepare_publication, confirm_publication, diagnostic, report_diagnostic, report_upgrade, online, cancelExit, page, serial: () => local_edit, owner: () => lifetime,
    flush: () => flush_draft_before_leaving(scheduler.flush, timeout),
  }
}
