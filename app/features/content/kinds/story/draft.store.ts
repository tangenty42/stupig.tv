import type { ContentDraftSnapshot, DraftCommand, DraftCommandKind, DraftLease, DraftReceipt, DraftResult } from '@shared/types/content-draft'
import type { ReferenceEditorSnapshot } from '@stupig/stml/reference-editor'
import { DraftUpgradeError } from '@shared/content-draft'
import { settings } from '@shared/settings'
import { defineStore } from 'pinia'
import { get_error_status } from '~/composables/useApi'
import { protect_draft } from '../../drafts/draft-page'
import { draft_scheduler, needs_confirmation } from '../../drafts/draft-session'
import { diagnostic_location } from '../../editor/editor-messages'

interface DraftApi {
  get: (input: { id?: string, story_id?: number, lease?: DraftLease }) => Promise<DraftResult>
  acquire: (input: { id: string, expected_epoch: number, page_id: string, token: string }) => Promise<DraftResult>
  command: (input: DraftCommand) => Promise<DraftResult>
}

type Phase = 'readonly' | 'acquiring' | 'editing' | 'uncertain' | 'releasing' | 'forbidden' | 'upgrade'
interface Execution { throttled?: true, receipt?: DraftReceipt, absent?: true }
interface ExecuteOptions { signal?: AbortSignal, before_publish?: (source: string) => boolean }

/** Uses getRandomValues rather than newer randomUUID, including supported old engines. */
export function draft_random_id(bytes = 16) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function useStoryDraftStore(target: string | number | null) {
  return defineStore(`content-draft:${target ?? 'new'}`, () => {
    const source = ref('')
    const cloud = shallowRef<ContentDraftSnapshot | null>(null)
    const phase = ref<Phase>('readonly')
    const visible = ref(false)
    const request_pending = ref(false)
    const pending_text = ref(false)
    const action_pending = ref(false)
    const recovery = ref<string | null>(null)
    const has_recovery = computed(() => recovery.value !== null)
    const local_references = shallowRef<ReferenceEditorSnapshot>()
    const reference_problem = computed(() => local_references.value?.source === source.value ? local_references.value.problem : null)
    const operation_message = ref('')
    const diagnostic_from = ref<number>()
    const diagnostic = computed(() => diagnostic_location(local_references.value, source.value, diagnostic_from.value, operation_message.value))
    const connection_message = ref('')
    const message = computed(() => connection_message.value || operation_message.value)
    const removed = ref(false)
    const initialized = computed(() => !! cloud.value)
    const dirty = computed(() => initialized.value && source.value !== cloud.value?.source)
    const unconfirmed_changes = computed(() => initialized.value && needs_confirmation(source.value, cloud.value?.source, pending_text.value))
    const unpublished_changes = computed(() => unconfirmed_changes.value || !! cloud.value?.unpublished_changes)
    const clock = ref(0)
    let deadline = 0
    const writable = computed(() => visible.value && phase.value === 'editing' && ! action_pending.value && clock.value < deadline)
    let api: DraftApi | null = null
    let current = () => false
    let lease: DraftLease | undefined
    let acquisition: Parameters<DraftApi['acquire']>[0] | null = null
    let page_id = ''
    let seq = 0
    let generation = 0
    let page_owner: number | undefined
    const reset_generation = ref(0)
    let pending: { command: DraftCommand, local: string } | null = null
    let release_task: Promise<void> | null = null
    let blocked_text: string | null = null
    let expiry_timer: ReturnType<typeof setTimeout> | null = null
    let wake: () => Promise<unknown> = () => cycle()
    let applying = false

    const now = () => performance.now()
    function alive(owner = generation) {
      return owner === generation && current()
    }
    const scheduler = draft_scheduler<Execution | undefined>({
      timing: 'throttle', delay: settings.app.content.draft.saveThrottleMs,
      dirty: () => unconfirmed_changes.value,
      allowed: forced => alive() && visible.value && !! lease && ! action_pending.value && ! release_task
        && source.value !== blocked_text && (forced || phase.value === 'editing'),
      advance: signal => execute_one('sync', undefined, { signal }),
      outcome: result => result?.throttled ? 'throttled' : result?.receipt?.ok ? 'confirmed' : result?.receipt ? 'rejected' : 'resync',
      wake: () => wake(),
    })
    const { schedule, stop: stop_timer, flush: flush_changes } = scheduler
    // Losing access invalidates the requests, but the mounted page still owns
    // the next account change until it is replaced or explicitly detached.
    function invalidate() {
      generation ++
      scheduler.reset()
      api = null
      current = () => false
      wake = () => cycle()
      if (expiry_timer !== null)
        clearTimeout(expiry_timer)
      deadline = 0
      lease = undefined
      acquisition = null
      pending = null
      pending_text.value = false
      seq = 0
      release_task = null
      page_id = ''
      applying = true
      source.value = ''
      applying = false
      cloud.value = null
      recovery.value = null
      local_references.value = undefined
      removed.value = false
      blocked_text = null
      operation_message.value = ''
      connection_message.value = ''
      phase.value = 'forbidden'
      request_pending.value = false
      action_pending.value = false
    }
    function clear() {
      page_owner = undefined
      invalidate()
    }
    function configure(client: DraftApi, is_current: () => boolean) {
      clear()
      page_owner = generation
      api = client
      current = is_current
      page_id = draft_random_id()
      phase.value = 'readonly'
      visible.value = false
      clock.value = now()
      return generation
    }
    function replace_text(text: string) {
      applying = true
      source.value = text
      applying = false
    }
    function lose(snapshot: ContentDraftSnapshot, recover = unconfirmed_changes.value) {
      if (recover)
        recovery.value = source.value
      // A same-source handoff leaves the editor mounted, so it may not emit again.
      if (local_references.value?.source !== snapshot.source)
        local_references.value = undefined
      lease = undefined
      acquisition = null
      pending = null
      pending_text.value = false
      seq = 0
      deadline = 0
      phase.value = 'readonly'
      cloud.value = snapshot
      replace_text(snapshot.source)
      operation_message.value = ''
    }
    function set_deadline(snapshot: ContentDraftSnapshot, started: number) {
      clock.value = now()
      deadline = now() + Math.max(0, snapshot.lease_remaining_ms - (now() - started) - settings.app.content.draft.leaseMarginMs)
      if (expiry_timer !== null)
        clearTimeout(expiry_timer)
      expiry_timer = setTimeout(() => {
        clock.value = now()
        if (phase.value === 'editing' && clock.value >= deadline)
          phase.value = 'uncertain'
      }, Math.max(0, deadline - now()))
    }
    function accept(result: DraftResult, started: number, sent?: DraftCommand) {
      // A successful exchange clears the connection warning, including a keepalive without text.
      connection_message.value = ''
      const snapshot = result.snapshot
      if (! snapshot) {
        invalidate()
        removed.value = true
        return
      }
      // execute_one already matched the kind and sequence. A replay after
      // expiry can confirm a save or discard without renewing the lease.
      const reset = sent?.kind === 'reset' && result.receipt?.ok
      if (reset)
        reset_generation.value ++
      const settled = reset || (sent?.source !== undefined && result.receipt?.ok)
      const preserve = settled ? source.value !== pending?.local : unconfirmed_changes.value
      if (! snapshot.owned && lease) {
        lose(snapshot, preserve)
        return
      }
      const previous = cloud.value
      cloud.value = snapshot
      if (! preserve)
        replace_text(snapshot.source)
      if (result.receipt) {
        const receipt = result.receipt
        if (['lease_lost', 'command_order'].includes(receipt.error ?? '')) {
          lose(snapshot)
          return
        }
        seq = receipt.seq
        pending = null
        pending_text.value = false
        if (! receipt.ok) {
          operation_message.value = receipt.message ?? '草稿操作未完成'
          diagnostic_from.value = source.value === (sent?.source ?? previous?.source) ? receipt.diagnostic_from : undefined
          if (sent?.source !== undefined)
            blocked_text = sent.source
        }
        else if (sent?.source !== undefined || receipt.kind !== 'sync') {
          operation_message.value = ''
          blocked_text = null
        }
      }
      if (! snapshot.owned) {
        phase.value = 'readonly'
        return
      }
      set_deadline(snapshot, started)
      clock.value = now()
      // Returning to the tab does not cancel a queued release. Its preceding
      // save may refresh the deadline, but cannot reopen the editor.
      phase.value = visible.value && ! release_task && clock.value < deadline ? 'editing' : 'uncertain'
    }
    function make_command(kind: DraftCommandKind, expected_revision?: number) {
      const snapshot = cloud.value!
      const text = ['sync', 'release'].includes(kind) && dirty.value && source.value !== blocked_text ? source.value : undefined
      const command: DraftCommand = {
        id: snapshot.id, lease: { ... lease! }, seq: seq + 1, kind,
        ... (text !== undefined ? { source: text } : {}),
        ... (['publish', 'reset'].includes(kind) ? { expected_revision: expected_revision ?? snapshot.draft_revision } : {}),
      }
      // Reset never sends the discarded text. Keep the local comparison point
      // alongside the original command through retries.
      pending = { command, local: source.value }
      pending_text.value = text !== undefined
      return command
    }
    async function execute_one(kind: DraftCommandKind = 'sync', expected_revision?: number, options: ExecuteOptions = {}): Promise<Execution | undefined> {
      if (! api || ! alive() || ! cloud.value || phase.value === 'upgrade' || (! visible.value && kind !== 'release'))
        return
      const owner = generation
      const started = now()
      request_pending.value = true
      try {
        if (! lease) {
          if (kind !== 'sync')
            return
          if (! acquisition) {
            const latest = await api.get({ id: cloud.value.id })
            if (! alive(owner) || ! visible.value)
              return
            accept(latest, started)
            if (! latest.snapshot)
              return
            if (latest.snapshot.occupied)
              return
            acquisition = { id: latest.snapshot.id, expected_epoch: latest.snapshot.lease_epoch, page_id, token: draft_random_id(32) }
          }
          phase.value = 'acquiring'
          // An unknown acquire outcome must retry the same identity, even when
          // a tokenless read would report our own newly acquired lease as busy.
          const candidate = acquisition
          const result = await api.acquire(candidate)
          if (! alive(owner))
            return
          acquisition = null
          if (result.snapshot?.owned) {
            lease = { epoch: result.snapshot.lease_epoch, page_id: candidate.page_id, token: candidate.token }
            seq = 0
          }
          accept(result, started)
          if (! visible.value && lease)
            set_visible(false)
          return
        }
        if (! pending && (phase.value === 'uncertain' || now() >= deadline) && kind !== 'release') {
          const latest = await api.get({ id: cloud.value.id, lease })
          if (! alive(owner))
            return
          accept(latest, started)
          if (options.signal?.aborted || ! lease || phase.value !== 'editing')
            return
        }
        if (! pending && kind === 'sync' && dirty.value && source.value !== blocked_text && ! action_pending.value && ! options.signal
          && scheduler.throttled()) {
          return { throttled: true }
        }
        if (! pending && kind === 'publish') {
          const snapshot = cloud.value
          if (! snapshot || dirty.value || reference_problem.value)
            return
          const { id, draft_revision, source: text } = snapshot
          if (options.before_publish && ! options.before_publish(text))
            return
          // No await may separate this check from creation of the publish
          // command. A lease refresh above may have supplied different text.
          if (! alive(owner) || ! visible.value || ! lease || phase.value !== 'editing' || reference_problem.value
            || dirty.value || source.value !== text || cloud.value?.id !== id
            || cloud.value?.draft_revision !== draft_revision || cloud.value?.source !== text) {
            return
          }
        }
        const sent = pending?.command ?? make_command(kind, expected_revision)
        if (sent.source !== undefined && kind === 'sync')
          scheduler.started()
        const result = await api.command(sent)
        if (! alive(owner))
          return
        if (result.receipt?.seq !== sent.seq || result.receipt.kind !== sent.kind) {
          if (result.snapshot && ! result.snapshot.owned)
            lose(result.snapshot)
          else
            phase.value = 'uncertain'
          return
        }
        accept(result, started, sent)
        return { receipt: result.receipt }
      }
      catch (error) {
        if (! alive(owner))
          return
        if (error instanceof DraftUpgradeError) {
          // Keep local edits, recovery and any unconfirmed text. Retrying the
          // same command against an incompatible server cannot confirm it.
          phase.value = 'upgrade'
          lease = undefined
          acquisition = null
          pending = null
          diagnostic_from.value = undefined
          connection_message.value = unconfirmed_changes.value
            ? '档案编辑器已升级，修改尚未保存。请先复制本地源码，再刷新页面'
            : error.message
          throw error
        }
        const status = get_error_status(error)
        if ([401, 403, 404].includes(status ?? 0)) {
          const deleting = pending?.command.kind === 'delete'
            || (pending?.command.kind === 'reset' && cloud.value?.story_id === null)
          invalidate()
          removed.value = status === 404
          operation_message.value = status === 404 ? '云端草稿已删除' : '当前身份无权访问云端草稿'
          // An absent target completes deletion, including a lost delete reply.
          // This observes absence; it does not invent a stored command receipt.
          if (status === 404 && deleting)
            return { absent: true }
        }
        else {
          phase.value = 'uncertain'
          connection_message.value = error instanceof Error ? error.message : '连接中断，已暂停编辑'
        }
        throw error
      }
      finally {
        if (alive(owner))
          request_pending.value = false
      }
    }
    function execute(kind: DraftCommandKind = 'sync', expected_revision?: number, options: ExecuteOptions = {}) {
      return scheduler.join(() => execute_one(kind, expected_revision, options))
    }
    async function cycle() {
      if (release_task)
        return release_task
      if (action_pending.value)
        return scheduler.pending()
      await execute()
    }
    async function open(input: { id?: string, story_id?: number }) {
      if (! api || ! alive() || phase.value === 'upgrade')
        return
      const owner = generation
      const started = now()
      const result = await api.get(input)
      if (! alive(owner))
        return
      accept(result, started)
    }
    async function action(kind: 'publish' | 'reset' | 'delete', expected_revision?: number, before_publish?: (source: string) => boolean) {
      if (! writable.value || (kind === 'publish' && reference_problem.value))
        return
      action_pending.value = true
      stop_timer()
      const owner = generation
      try {
        const flight = scheduler.pending()
        if (flight)
          await flight
        if (! alive(owner) || ! lease || phase.value !== 'editing')
          return
        if (kind === 'publish' && dirty.value) {
          if (source.value === blocked_text)
            return
          await execute()
          if (! alive(owner) || dirty.value || pending || ! lease || phase.value !== 'editing')
            return
        }
        const result = await execute(kind, expected_revision, { before_publish })
        return result?.absent === true
          || (result?.receipt?.kind === kind && result.receipt.ok)
      }
      finally {
        if (alive(owner)) {
          action_pending.value = false
          schedule()
        }
      }
    }
    function set_visible(value: boolean) {
      const visible_before = visible.value
      visible.value = value
      clock.value = now()
      if (value) {
        if (! release_task) {
          if (lease && ! visible_before)
            phase.value = 'uncertain'
          void cycle().catch(() => {})
        }
        return
      }
      stop_timer()
      if (! lease || release_task)
        return
      phase.value = 'releasing'
      const owner = generation
      const task = (async () => {
        try {
          const flight = scheduler.pending()
          if (flight)
            await flight.catch(() => {})
          if (! alive(owner))
            return
          if (pending)
            await execute('release')
          if (alive(owner) && lease && ! pending) {
            const result = await execute('release')
            // A failed validation renews the server lease. Hand it over without
            // the rejected text, which lose() will keep in the recovery panel.
            if (alive(owner) && lease && result?.receipt?.error === 'validation_failed')
              await execute('release')
          }
        }
        catch {}
      })().finally(() => {
        if (release_task === task) {
          release_task = null
          if (visible.value && alive(owner))
            void cycle().catch(() => {})
        }
      })
      release_task = task
    }
    function check_writable() {
      clock.value = now()
      if (clock.value >= deadline && phase.value === 'editing')
        phase.value = 'uncertain'
      return writable.value
    }
    function can_write_now() {
      return ! applying && visible.value && phase.value === 'editing' && ! action_pending.value && now() < deadline
    }
    function capture_write_permit() {
      const allowed = can_write_now()
      const owner = generation
      const epoch = lease?.epoch
      const reset = reset_generation.value
      return () => allowed && alive(owner) && lease?.epoch === epoch && reset === reset_generation.value && can_write_now()
    }
    function set_reference_snapshot(snapshot: ReferenceEditorSnapshot) {
      local_references.value = snapshot
    }
    function restore_recovery() {
      if (! can_write_now() || recovery.value === null)
        return false
      local_references.value = undefined
      source.value = recovery.value
      recovery.value = null
      return true
    }
    watch(operation_message, () => {
      diagnostic_from.value = undefined
    }, { flush: 'sync' })
    watch(source, () => {
      if (diagnostic_from.value !== undefined)
        operation_message.value = ''
      if (applying)
        return
      if (source.value !== blocked_text)
        blocked_text = null
      schedule()
    }, { flush: 'sync' })
    protect_draft({
      flush: flush_changes,
      dirty: () => alive() && unconfirmed_changes.value,
      recovery: () => alive() && has_recovery.value,
      busy: () => alive() && (action_pending.value || (!! pending && pending.command.kind !== 'sync')),
    })
    return { source, cloud, phase, visible, writable, initialized, dirty, unconfirmed_changes, unpublished_changes, request_pending, action_pending, reference_problem, recovery, has_recovery, message, diagnostic, removed,
      configure, clear, open, cycle, flush_changes, action, set_visible, check_writable,
      can_write_now, capture_write_permit, set_reference_snapshot, restore_recovery,
      reset_generation, owns: (owner: number) => owner === generation, owns_page: (owner: number) => owner === page_owner,
      set_cycle_trigger: (trigger: () => Promise<unknown>) => { wake = trigger } }
  })()
}
