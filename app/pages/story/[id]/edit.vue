<template>
  <div class="space-y-12 pb-12 pt-8">
    <div v-if="private_blocked" class="py-12 text-center text-slate-500 dark:text-slate-400">
      编辑云端草稿需要『蠢猪档案·完全』权限
    </div>

    <MyContentEntryToolbar v-if="! cloud && ! private_blocked" />
    <!-- Animate entry when a draft becomes available. Clear its content immediately on loss of access. -->
    <Transition v-if="! private_blocked" name="site-page" :mode="cloud ? 'out-in' : undefined" :css="!! cloud">
      <div v-if="cloud" key="ready">
        <MyContentEditorWorkspace
          :key="editor_session_key"
          ref="story_editor"
          v-model="source"
          :header="header_meta ? { title: header_meta.title, labels: header_labels, desc: header_desc, cover: header_cover, coverUrl: header_cover_url, coverImage: header_cover_image, date: header_date } : null"
          :panel="is_edit ? attachment_panel : undefined"
          :upload-picks="upload_picks"
          :history-key="cloud.lease_epoch"
          :readonly="! tab_writable"
          :allow-write="can_write_now"
          :entry-id="story_id === null ? null : String(story_id)"
          :story-id="story_id"
          :view-state-key="user ? `${user.id}:${cloud.id}` : null"
          kind="story"
          :extra-issue="editing.draft_diagnostic.value"
          :commands="{ status: draft_status, discard: confirm_abandon_draft, refresh: refresh_version, publish: on_save_click, publishing: save_pending }"
          :stories="existing_stories"
          :stories-failure="stories_completion_failure"
          :lookup-references="content.reference_targets"
          @references="set_reference_snapshot"
        >
          <template #actions="{ text }">
            <Button
              v-if="is_edit"
              severity="danger"
              :text="text"
              size="small"
              label="删除"
              :loading="save_pending || delete_impact_loading"
              :disabled="save_pending || delete_impact_loading || ! tab_writable"
              @click="confirm_delete_story"
            >
              <template #icon>
                <MyIcon name="lucide:trash-2" />
              </template>
            </Button>
          </template>
        </MyContentEditorWorkspace>
      </div>

      <MyContentListLoadError v-else-if="draft_open_error === 'failed'" key="load-failed" class="py-12" @retry="retry_draft_open" />
      <div v-else-if="draft_open_error" key="unavailable" class="py-12 text-center text-slate-500 dark:text-slate-400">
        <template v-if="draft_open_error === 'upgrade'">
          {{ draft_upgrade_message }}
        </template>
        <template v-else>
          {{ draft_open_error === 'forbidden' ? '当前身份无权访问云端草稿' : '云端草稿不存在或已被删除' }}
        </template>
      </div>
      <MyLoading v-else key="loading" label="正在连接云端草稿……" show-label />
    </Transition>

    <MyAppUpdateButton v-if="private_blocked || ! cloud" class="justify-center" @refresh="refresh_version" />

    <MyContentDeleteImpact
      v-model:visible="delete_visible" :impact="delete_impact"
      :pending="save_pending" :disabled="! tab_writable" @confirm="delete_story_confirmed"
    />

    <MyContentEditorLeaveDialog ref="leave_dialog" :leaving="draft_leave_visible" @finish="finish_draft_leave" />

    <MyContentDraftRecovery v-model:visible="recovery_visible" :text="recovery ?? ''" discard-on-close>
      <Button type="button" label="恢复到编辑器" fluid size="large" outlined :disabled="! tab_writable" @click="restore_recovery">
        <template #icon>
          <MyIcon name="lucide:undo-2" />
        </template>
      </Button>
    </MyContentDraftRecovery>
  </div>
</template>

<script setup lang="ts">
import type MyContentEditorWorkspace from '~/components/MyContent/EditorWorkspace.vue'
import { draft_upgrade_message } from '@shared/content-draft'
import { content_name_key } from '@shared/content-reference'
import { parse_story_html, story_lint_limits } from '@shared/content-story-html'
import { settings } from '@shared/settings'
import { coverAccessProblem, parseIdReference } from '@stupig/stml/id-references'
import { withReferenceFragment } from '@stupig/stml/urls'
import { content_browser_navigation } from '~/features/content/browser-navigation'
import { useStoryEditing } from '~/features/content/kinds/story/editing'
import { format_event_range } from '~/features/content/kinds/story/event'
import { editor_front_matter } from '~/features/content/stml/header'
import { parse_route_id } from '~/utils/route-id'

definePageMeta({
  middleware: 'require-story-draft-auth',
  update_in_editor_toolbar: true,
  // Remount per story id: setup (story fetch, draft-store init/restore, sync
  // subscriptions) assumes a fresh instance — a reused one would carry the
  // previous story's draft into the create page (and vice versa).
  key: route => route.path,
})

const route = useRoute()
const time_context = useDisplayTimeContext()
// Bind the editor and its store to the same ID for the lifetime of this page.
const raw_id = route.params.id
const cloud_draft_id = typeof raw_id === 'string' ? /^draft-([a-f0-9]{32})$/.exec(raw_id)?.[1] : undefined
const story_id = parse_route_id(raw_id)
const is_edit = story_id !== null
if (! is_edit && ! cloud_draft_id && raw_id !== 'new')
  throw createError({ statusCode: 404 })

const story_editor = ref<InstanceType<typeof MyContentEditorWorkspace>>()
const { content } = useApi()
const editing = useStoryEditing({
  story_id,
  draft_id: cloud_draft_id,
  editor: {
    format_for_save: () => story_editor.value?.format_for_save?.(),
    validate: text => story_editor.value?.validate(text) ?? null,
  },
  attachment_interaction: content_browser_navigation,
})
const { draft_leave_visible, finish_draft_leave } = editing
const leave_dialog = useTemplateRef<{ refresh_version: () => Promise<void> }>('leave_dialog')
const refresh_version = () => leave_dialog.value?.refresh_version()
if (import.meta.client) {
  // Match the page key, including transitions to a different draft on the same route record.
  const editing_path = route.path
  onScopeDispose(useRouter().beforeEach((to, from) => {
    if (from.path === editing_path && to.path !== editing_path)
      return editing.before_draft_leave()
  }))
}
await editing.ready
const { user, source, existing_stories, stories_completion_failure, attachment_panel } = editing
useBreadcrumbTitle(() => existing_stories.value?.find(story => story.id === story_id)?.title)

const story_source_config = computed(() => ({
  ... story_lint_limits(settings.app.content.kinds.story),
  existing_titles: existing_stories.value
    ?.filter(story => story.id !== story_id)
    .map(story => ({ id: story.id, title: story.title })),
}))

const header_source = computed(() => editor_front_matter(source.value))
const header_meta = computed(() => parse_story_html(header_source.value, story_source_config.value).meta)

useHead({ title: '蠢猪档案 - 编辑' })

useSeoMeta({ robots: 'noindex, nofollow' })
const header_labels = computed(() => header_meta.value?.labels ?? [])
const header_desc = computed(() => header_meta.value?.description ?? null)
const header_cover_source = computed(() => header_meta.value?.cover ?? null)
const header_cover_reference = computed(() => parseIdReference(header_cover_source.value ?? ''))
const header_date = computed(() => {
  const meta = header_meta.value
  return meta ? format_event_range(meta.event_precision, meta.event_entries, time_context.value.timezone) : null
})

const stored_attachments = computed(() => attachment_panel.catalog.data.value?.attachments ?? (attachment_panel.catalog.active ? null : []))
const header_cover_file = computed(() => {
  const cover = header_cover_source.value
  if (! cover)
    return undefined
  const stable = header_cover_reference.value
  return stored_attachments.value?.find(item => (stable ? (item.reference_id ?? String(item.id)) === stable.id : content_name_key(item.file_name) === content_name_key(cover)) && item.is_image && ! coverAccessProblem(item.is_private, item.original_only))
})
const header_cover_url = computed(() => {
  const url = header_cover_file.value?.url
  return url ? withReferenceFragment(url, header_cover_reference.value?.suffix) : null
})
const header_cover_image = computed(() => header_cover_file.value?.image)
const header_cover = computed(() => header_cover_reference.value ? header_cover_file.value?.file_name ?? null : header_cover_source.value)

const { cloud, private_blocked, editor_session_key,
  draft_status, save_pending, tab_writable,
  set_reference_snapshot, restore_recovery,
  confirm_abandon_draft,
  on_save_click, confirm_delete_story, delete_visible, delete_impact, delete_impact_loading, delete_story_confirmed,
  upload_picks, can_write_now, draft_open_error, retry_draft_open, recovery, has_recovery, dismiss_recovery } = editing

const recovery_visible = computed({
  get: () => has_recovery.value,
  set: (value: boolean) => {
    if (! value)
      dismiss_recovery()
  },
})
</script>
