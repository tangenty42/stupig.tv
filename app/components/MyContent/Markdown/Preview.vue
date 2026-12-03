<template>
  <!-- Invisible <MyIcon> instances that pull every v-html-only icon into the
       bundle; see compiled_icons below. -->
  <div class="hidden" aria-hidden="true">
    <MyIcon v-for="icon in compiled_icons" :key="icon" :name="icon" />
  </div>

  <MyContentMarkdownBody
    v-if="body_markdown.trim()"
    ref="body_component"
    :html="render_result.html"
    @click="on_preview_click"
    @auxclick="on_preview_auxclick"
    @keydown="on_preview_keydown"
  />
  <p v-else-if="emptyText" class="py-10 text-center text-sm text-slate-400 dark:text-slate-500">
    {{ emptyText }}
  </p>

  <ClientOnly>
    <MyImagePreview
      v-if="render_result.images.length"
      v-model:visible="preview_visible"
      :images="preview_images"
      :initial-index="preview_index"
    />
  </ClientOnly>
</template>

<script setup lang="ts">
import type { ContentStoryAttachment, ContentStorySummary } from '@shared/types/content'
import { settings } from '@shared/settings'
import { useAttachmentDownload } from '~/features/content/attachments/download'
import { private_attachment_open_denied_message } from '~/features/content/attachments/presentation'
import { attachment_is_media, attachment_is_restricted } from '~/features/content/attachments/rules'
import { save_url_as } from '~/features/content/browser-navigation'
import { useStoryPreview } from '~/features/content/markdown/preview'
import { attachment_for_link } from '~/features/content/markdown/preview/attachment-links'
import { story_compiled_icons } from '~/features/content/markdown/render/compiled-icons'

const props = withDefaults(defineProps<{
  markdown: string
  storyId?: number | null
  attachments?: ContentStoryAttachment[]
  folders?: string[]
  canReadPrivate?: boolean
  emptyText?: string
  /** Known stories so `[](@title)` references render as story cards. */
  stories?: ContentStorySummary[]
  /**
   * Set by a host that can act on a folder card (reveal the folder in its
   * attachment list). Left off, the card renders inert.
   */
  folderOpenable?: boolean
  /** Simulate a reader without secret access while retaining the author's editing data. */
  publicView?: boolean
}>(), {
  storyId: null,
  attachments: () => [],
  folders: () => [],
  canReadPrivate: false,
  emptyText: '',
  stories: () => [],
  folderOpenable: false,
  publicView: false,
})

const emit = defineEmits<{
  /** A folder card was activated; the host decides where the folder opens. */
  'folder-open': [folder: string]
}>()

// Every icon the rendered v-html can contain must be pre-registered (see
// story_compiled_icons); the hidden div above forces them into the bundle,
// an icon missing from the list renders blank in the preview.
const compiled_icons = story_compiled_icons

const static_url = useStaticUrl()
const attachment_download = useAttachmentDownload()
const { error: toast_error, info: toast_info } = useMyToast()
const preview_visible = ref(false)
const preview_index = ref(0)
const preview_images = ref<string[]>([])

const { body_markdown, render_result, preview_attachments } = useStoryPreview(() => props.markdown, {
  story_id: () => props.storyId,
  attachments: () => props.attachments,
  folders: () => props.folders,
  can_read_private: () => props.canReadPrivate,
  stories: () => props.stories,
  static_url,
  lqip_max_bytes: settings.app.content.image.lqipMaxBytes,
  folder_card_openable: () => props.folderOpenable,
  public_view: () => props.publicView,
})

/** The folder a click/keypress targets, or null when it is not a folder card. */
function folder_from_event(event: Event) {
  if (! (event.target instanceof HTMLElement)) {
    return null
  }
  return event.target.closest<HTMLElement>('[data-folder-card]')?.dataset.folderCard ?? null
}

const body_component = useTemplateRef<{ el: HTMLElement | null }>('body_component')
const story_body = computed(() => body_component.value?.el ?? null)

/** All readable attachments use the same authenticated resolver. */
const plain_attachments_by_url = computed(() => new Map(preview_attachments.value.filter(file => file.url).map(file => [static_url(file.url), file])))
const denied_attachments_by_url = computed(() => new Map(
  props.publicView || ! props.canReadPrivate
    ? props.attachments.filter(file => file.url && attachment_is_restricted(file)).map(file => [static_url(file.url), file])
    : [],
))
watch([() => props.publicView, () => props.canReadPrivate], () => {
  preview_visible.value = false
  preview_images.value = []
  preview_index.value = 0
})

/** Saves an attachment under its row name instead of opening the nameless object URL. */
async function download_plain(attachment: ContentStoryAttachment) {
  const story_id = props.storyId
  if (! story_id)
    return
  try {
    save_url_as(await attachment_download.sign(story_id, attachment.file_name))
  }
  catch {
    toast_error('附件下载失败')
  }
}

function preview_image_from_event(event: Event) {
  if (! (event.target instanceof HTMLElement)) {
    return null
  }
  return event.target.closest<HTMLImageElement>('img[data-preview-index]')
}

function open_image_preview(image: HTMLImageElement) {
  const index = Number(image.dataset.previewIndex)
  if (! Number.isInteger(index) || index < 0 || index >= render_result.value.images.length) {
    return
  }
  preview_index.value = index
  preview_images.value = [... render_result.value.images]
  story_body.value?.querySelectorAll<HTMLImageElement>('img[data-preview-index]').forEach((item) => {
    const item_index = Number(item.dataset.previewIndex)
    if (Number.isInteger(item_index) && item_index >= 0 && item_index < preview_images.value.length) {
      preview_images.value[item_index] = item.src
    }
  })
  preview_visible.value = true
}

function on_preview_click(event: MouseEvent) {
  if (block_invalid_link(event))
    return
  const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null
  if (block_denied_attachment_link(event, link))
    return
  const image = preview_image_from_event(event)
  if (image) {
    open_image_preview(image)
    return
  }
  // A plain attachment link saves under its row name; media stay viewable and
  // keep their native tab navigation.
  const attachment = link?.matches('.link-card, .link-group-target') ? attachment_for_link(plain_attachments_by_url.value, link) : undefined
  if (attachment && ! attachment_is_media(attachment)) {
    event.preventDefault()
    void download_plain(attachment)
    return
  }
  const folder = folder_from_event(event)
  if (folder) {
    activate_folder(folder)
  }
}

function on_preview_auxclick(event: MouseEvent) {
  if (event.button === 1 && ! block_invalid_link(event) && event.target instanceof Element)
    block_denied_attachment_link(event, event.target.closest<HTMLAnchorElement>('a[href]'))
}

function block_invalid_link(event: Event) {
  if (! (event.target instanceof Element) || ! event.target.closest('a[data-invalid-link]:not([href])'))
    return false
  event.preventDefault()
  toast_info('链接无效~')
  return true
}

function block_denied_attachment_link(event: MouseEvent, link: HTMLAnchorElement | null) {
  if (! link)
    return false
  const denied = denied_attachments_by_url.value
  const same_origin = link.origin === link.ownerDocument.location?.origin
  if (! attachment_for_link(denied, link) && ! (same_origin && denied.has(link.pathname + link.search)))
    return false
  event.preventDefault()
  toast_info(private_attachment_open_denied_message)
  return true
}

function activate_folder(folder: string) {
  if (props.folderOpenable) {
    emit('folder-open', folder)
  }
  else {
    toast_info('预览中无法打开附件列表~')
  }
}

function on_preview_keydown(event: KeyboardEvent) {
  if (event.key !== 'Enter' && event.key !== ' ') {
    return
  }
  if (event.key === 'Enter' && block_invalid_link(event))
    return
  const image = preview_image_from_event(event)
  if (image) {
    event.preventDefault()
    open_image_preview(image)
    return
  }
  const folder = folder_from_event(event)
  if (folder) {
    event.preventDefault()
    activate_folder(folder)
  }
}
</script>

<style scoped src="./story-body.css"></style>
