import type { ContentStoryBody, ContentStorySummary } from '@shared/types/content'
import { settings } from '@shared/settings'
import { sync_resource } from '@shared/types/sync'
import { read_content_resource } from '../../resource'

/** Shared published-story query used by list, reader and editor pages. */
export function useStories(list_visible?: Readonly<Ref<boolean>>) {
  const { content } = useApi()
  const stories = useSyncedState<ContentStorySummary[] | null>('stories', () => null)
  const loading = useState('stories_loading', () => false)
  const error = useState('stories_error', () => false)
  const ready = useSyncedData(
    computed(() => ! list_visible || list_visible.value ? sync_resource('content_stories', 'all') : null),
    () => content.list_stories(),
    stories,
    loading,
    {
      polling_interval: list_visible ? settings.app.content.kinds.story.visitorPollIntervalSeconds * 1000 : undefined,
      on_data: () => { error.value = false },
      on_error: () => { error.value = true },
      default_error_toast: true,
    },
  )

  return { stories, loading, error, ready }
}

/** One story body with the same shared absence, refresh and hydration semantics. */
export function useStory(story_key: Readonly<Ref<string | number>>) {
  const { content } = useApi()
  const scope = String(story_key.value)
  const story = useSyncedState<ContentStoryBody | null>(`story_view_${scope}`, () => null)
  const loading = useState(`story_view_loading_${scope}`, () => false)
  const error = useState(`story_view_error_${scope}`, () => false)
  const story_id = computed(() => Number(story_key.value))
  const body_resource = computed(() => Number.isInteger(story_id.value) && story_id.value > 0 ? sync_resource('content_story', story_id.value) : null)
  // The viewer's document includes resolved attachment and story cards.
  const projection_resources = computed(() => body_resource.value
    ? [body_resource.value, sync_resource('content_attachments', story_id.value), sync_resource('content_stories', 'all')]
    : [])
  const ready = useSyncedData(
    projection_resources,
    () => read_content_resource(() => content.get_story_body(story_id.value)),
    story,
    loading,
    {
      query_key: body_resource,
      on_data: () => { error.value = false },
      on_error: () => { error.value = true },
      default_error_toast: true,
    },
  )

  return { story, loading, error, ready }
}
