<template>
  <div class="min-h-screen overflow-x-clip" :style="app_layout_vars">
    <Toast position="center">
      <template #message="{ message }">
        <MyIcon :name="toast_icons[message.severity ?? 'info'] ?? 'lucide:info'" class="p-toast-message-icon" aria-hidden="true" />
        <div class="p-toast-message-text min-w-0" :data-p="message.severity">
          <span class="p-toast-summary" :data-p="message.severity">{{ message.summary }}</span>
          <div v-if="message.detail" class="p-toast-detail" :data-p="message.severity">
            <component :is="message.detail" v-if="typeof message.detail === 'function'" />
            <template v-else>
              {{ message.detail }}
            </template>
          </div>
        </div>
      </template>
    </Toast>
    <ConfirmPopup :pt="{ transition: confirm_popup_transition }">
      <template #accepticon>
        <MyIcon name="lucide:check" />
      </template>
      <template #message="{ message }">
        <div class="p-confirmpopup-content">
          <MyIcon name="lucide:triangle-alert" class="shrink-0 text-xl text-amber-500" />
          <span>{{ message.message }}</span>
        </div>
      </template>
    </ConfirmPopup>

    <header
      ref="app_header"
      class="fixed inset-x-0 top-0 z-50 isolate transition-all duration-200 before:pointer-events-none before:absolute before:inset-0 before:opacity-0 before:backdrop-blur-[16px] before:transition-opacity before:duration-200"
      :class="scrolled ? 'border-b border-slate-200 bg-white/80 shadow-sm dark:border-slate-700 dark:bg-gray-900/80 before:opacity-100' : 'border-b border-transparent bg-transparent'"
    >
      <div class="relative mx-auto max-w-5xl">
        <div
          class="relative z-20"
          :style="logo_spacer_style"
        />

        <Transition name="route-loading">
          <span
            v-if="route_loading"
            class="absolute left-3 top-[0.6rem] z-20 size-10"
            :style="indicator_shift_style"
          >
            <MyIcon name="lucide:loader-circle" size="2.5rem" class="animate-spin text-slate-400" />
          </span>
        </Transition>

        <NuxtLink
          class="absolute left-3 top-[0.6rem] z-20 transition-[filter] duration-300 hover:blur-[1px] active:blur-[1px]"
          :class="{ invisible: header_shift_progress === 1 }"
          :style="logo_style"
          to="/"
          aria-label="Stupig Logo"
        >
          <MyIcon
            name="stupig:stupig-fancy"
            mode="svg"
            class="h-10 w-auto transition-opacity duration-200 dark:hidden"
            :class="{ 'opacity-30': route_loading }"
          />
          <MyIcon
            name="stupig:stupig-fancy-light"
            mode="svg"
            class="hidden h-10 w-auto transition-opacity duration-200 dark:block"
            :class="{ 'opacity-30': route_loading }"
          />
        </NuxtLink>

        <div class="absolute right-2 top-2 z-30 flex items-center gap-2">
          <MyAppUpdate v-if="! route.meta.update_in_editor_toolbar" />
          <Button aria-label="切换浅色 / 深色模式" class="aspect-square" text severity="secondary" @click="toggle_color_mode">
            <template #icon>
              <MyIcon :name="my_color_mode === 'dark' ? 'lucide:sun' : 'lucide:moon'" />
            </template>
          </Button>
          <MyProfileHoverCard v-if="!! user" :profile="user" @logout="logout" />
          <Button v-else label="登录 / 注册" size="small" severity="secondary" text @click="auth_dialog_visible = true">
            <template #icon>
              <MyIcon name="lucide:user" />
            </template>
          </Button>
        </div>

        <div
          class="breadcrumb-row relative z-10 flex items-center px-4 transition-opacity duration-200"
          :class="{ 'opacity-30': route_loading }"
          :style="breadcrumb_row_style"
        >
          <Breadcrumb :home="breadcrumb_home" :model="breadcrumb_items" class="!border-0 !bg-transparent !p-0">
            <template #item="{ item, props }">
              <NuxtLink v-if="item.route" v-slot="{ href, navigate }" :to="item.route" custom>
                <a :href="href || undefined" v-bind="props.action" class="text-xs" @click="navigate">
                  <MyIcon v-if="item.icon" :name="item.icon" />
                  <span :data-page-title="item.pageTitle || undefined">{{ item.label }}</span>
                </a>
              </NuxtLink>
              <span v-else v-bind="props.action" class="text-xs" :data-page-title="item.pageTitle || undefined">{{ item.label }}</span>
            </template>
            <template #separator>
              <MyIcon name="lucide:chevron-right" class="text-xs text-slate-400" />
            </template>
          </Breadcrumb>
        </div>
      </div>
    </header>

    <main class="mx-auto min-h-screen max-w-5xl px-4 pt-36">
      <NuxtPage :transition="page_transition" />
    </main>

    <footer class="mx-auto mt-64 mb-8 max-w-5xl space-y-4 px-4 py-8 text-center text-muted-color">
      <p class="flex items-center justify-center gap-2 text-sm">
        <MyIcon name="stupig:stupig-regular" mode="svg" class="h-6 w-auto" aria-hidden="true" />
        © {{ copyright_year }} 蠢猪小组 版权所有
      </p>
      <div class="flex flex-wrap justify-center gap-x-3 gap-y-2 text-xs">
        <NuxtLink class="link" to="/legal">
          协议与政策
        </NuxtLink>
        <NuxtLink class="link" to="/legal/terms/latest">
          用户协议
        </NuxtLink>
        <NuxtLink class="link" to="/legal/privacy/latest">
          隐私政策
        </NuxtLink>
        <NuxtLink class="link" to="/legal/cookies/latest">
          Cookie 政策
        </NuxtLink>
      </div>
    </footer>
    <ClientOnly><MyAccountPolicyPrompt v-if="user" :key="user.id" :blocked="auth_dialog_visible || setting_password" /></ClientOnly>
    <MyAccountTurnstileDialog />
    <MyAccountAuthDialog v-model:visible="auth_dialog_visible" @setting-password="setting_password = $event" />
  </div>
</template>

<script lang="ts" setup>
import { story_list_path, story_path } from '@shared/content/story-path'
import { confirm_popup_transition } from '~/composables/useMyConfirm'
import { useAccountIdentity } from '~/features/account/auth'
import { provide_app_update } from '~/features/app-update/browser'
import { parse_route_id } from '~/utils/route-id'
import { datetime_read } from '~/utils/time'

provide_app_update()
const { clear: clear_toasts } = useMyToast()
const toast_icons: Record<string, string> = {
  success: 'lucide:check',
  info: 'lucide:info',
  warn: 'lucide:triangle-alert',
  error: 'lucide:circle-x',
}
const time = useDisplayTimeContext()
const copyright_year = computed(() => datetime_read(time.value.now_ms, time.value.timezone).year)
const account = useAccountIdentity()
const { user, logout } = account
const color_mode = useColorMode()
const my_color_mode = useMyColorMode()
const route = useRoute()
const nuxt_app = useNuxtApp()
const page_transition = { name: 'site-page', mode: 'out-in', appear: true } as const
// Page-loading state emitted around client-side navigations; throttled by
// Nuxt so quick route changes don't flash the icon.
const { isLoading: route_loading } = useLoadingIndicator()

const breadcrumb_label = useBreadcrumbLabel()
const breadcrumb_home = {
  icon: 'lucide:house',
  label: '首页',
  route: '/',
}
const breadcrumb_items = computed(() => {
  if (route.path === '/') {
    return []
  }
  if (route.path === '/contact') {
    return [{ label: '联系我们' }]
  }
  if (route.path === '/admin') {
    return [{ label: '控制台' }]
  }
  if (route.path === '/legal' || route.path.startsWith('/legal/')) {
    const [, , key, version] = route.path.split('/')
    return [
      { label: '协议与政策', route: key ? '/legal' : undefined },
      ... key ? [{ label: breadcrumb_label.value, pageTitle: true, route: version ? `/legal/${key}` : undefined }] : [],
      ... version ? [{ label: version === 'edit' ? '编辑' : version === 'latest' ? '最新正文' : `第 ${version} 版` }] : [],
    ]
  }
  if (route.path === story_list_path) {
    return [{ label: '蠢猪档案' }]
  }
  if (route.path.startsWith(`${story_list_path}/`)) {
    const story_id = parse_route_id(route.params.id)
    const editing = route.path.endsWith('/edit')
    return [
      { label: '蠢猪档案', route: story_list_path },
      { label: breadcrumb_label.value, pageTitle: true, route: editing && story_id !== null ? story_path(story_id) : undefined },
      ... editing ? [{ label: '编辑' }] : [],
    ]
  }
  if (route.path.startsWith('/u/')) {
    const id = parse_route_id(route.params.id)
    return [{ label: id === null ? '用户主页' : `用户主页 #${id}` }]
  }

  return route.path
    .split('/')
    .filter(Boolean)
    .map(segment => ({ label: decodeURIComponent(segment) }))
})

// Document title follows the breadcrumb trail (首页 excluded); pages with
// richer data (story/user titles) override it with their own useHead.
const document_title = computed(() => {
  const parts = breadcrumb_items.value.map(item => item.label)
  return parts.length ? parts.join(' - ') : undefined
})
useHead({ title: document_title })

const public_config = useRuntimeConfig().public
const site_url = public_config.site.url

useSeoMeta({
  description: '我们是来自广州市西关外国语学校的 Stupig 蠢猪小组！！！',
  ogSiteName: 'Stupig 蠢猪小组',
  ogType: 'website',
  ogUrl: computed(() => `${site_url}${route.path}`),
})

const static_url = useStaticUrl()
useHead({
  link: computed(() => [
    { rel: 'canonical', href: `${site_url}${route.path}` },
    { rel: 'icon', href: static_url('public://imgs/stupig-icon.svg') },
  ]),
})

const header_shift_distance = 80
const header_shift_progress = ref(0)
const scrolled = computed(() => header_shift_progress.value > 0)
// The indicator sits in the logo's slot and its centre tracks the logo while
// the header is expanded, then settles onto the breadcrumb row's centre once
// the row has slid up to fill the header. Kept on a wrapper so the icon's spin
// animation owns its own `transform`.
const indicator_shift_style = computed(() => ({
  transform: `translateY(-${0.125 * header_shift_progress.value}rem)`,
}))
const logo_spacer_style = computed(() => {
  const progress = header_shift_progress.value
  const remaining = 1 - progress

  return {
    height: `${3.4 * remaining}rem`,
  }
})
const logo_style = computed(() => {
  const progress = header_shift_progress.value

  return {
    opacity: 1 - progress,
    transform: `translateY(-${0.6 * progress}rem)`,
  }
})
const breadcrumb_row_style = computed(() => ({
  '--header-shift-progress': header_shift_progress.value,
  // Only once the row has slid under the logo slot does the indicator share
  // that space, so the trail steps aside for it.
  '--indicator-inset': route_loading.value ? 1 : 0,
  'height': `${2.25 + 1.25 * header_shift_progress.value}rem`,
}))

// Live total height of the fixed header (logo spacer + breadcrumb row), so
// sticky content (story headings) can pin right below it. The measured px
// value tracks the header's shrink animation frame-by-frame; the rem formula
// is only the SSR / pre-measurement fallback.
const app_header = useTemplateRef<HTMLElement>('app_header')
const app_header_height = ref<number | null>(null)
const app_half_viewport_width = ref('50vw')
const app_layout_vars = computed(() => ({
  '--app-half-viewport': app_half_viewport_width.value,
  '--app-header-height': app_header_height.value === null
    ? `${3.4 * (1 - header_shift_progress.value) + 2.25 + 1.25 * header_shift_progress.value}rem`
    : `${app_header_height.value}px`,
}))

function on_scroll() {
  header_shift_progress.value = Math.min(Math.max(window.scrollY / header_shift_distance, 0), 1)
}
function on_escape_key(event: KeyboardEvent) {
  if (event.key === 'Escape')
    clear_toasts()
}
let header_observer: ResizeObserver | null = null
let viewport_observer: ResizeObserver | null = null
let stop_hydration_hook: (() => void) | undefined
function hide_app_loading_mask() {
  (window as Window & { __hide_app_loading_mask?: () => void }).__hide_app_loading_mask?.()
}
onMounted(() => {
  if (! CSS.supports('overflow', 'clip')) {
    // Full-bleed bands must exclude scrollbar gutters when the app root
    // cannot clip them. Keep sticky content on the document's scroll root.
    const measure_viewport = () => app_half_viewport_width.value = `${document.documentElement.clientWidth / 2}px`
    measure_viewport()
    viewport_observer = new ResizeObserver(measure_viewport)
    viewport_observer.observe(document.documentElement)
  }
  // The app shell may mount before a page has finished hydrating.
  if (nuxt_app.isHydrating)
    stop_hydration_hook = nuxt_app.hooks.hookOnce('app:suspense:resolve', hide_app_loading_mask)
  else
    hide_app_loading_mask()

  on_scroll()
  window.addEventListener('scroll', on_scroll, { passive: true })
  window.addEventListener('keydown', on_escape_key)
  if (app_header.value) {
    header_observer = new ResizeObserver(() => {
      app_header_height.value = app_header.value?.offsetHeight ?? null
    })
    header_observer.observe(app_header.value)
  }
})
onUnmounted(() => {
  stop_hydration_hook?.()
  window.removeEventListener('scroll', on_scroll)
  window.removeEventListener('keydown', on_escape_key)
  header_observer?.disconnect()
  viewport_observer?.disconnect()
})

const auth_dialog_visible = ref(false)
const setting_password = ref(false)

function toggle_color_mode() {
  color_mode.preference = color_mode.value === 'dark' ? 'light' : 'dark'
}

await account.ready
</script>

<style scoped>
.breadcrumb-row {
  overflow-x: auto;
  scrollbar-width: none;
  /* Reserve the logo slot for the loading indicator once the header is folded. */
  padding-inline-start: calc(1rem + 2.75rem * var(--header-shift-progress) * var(--indicator-inset, 0));
  transition: padding-inline-start 0.2s ease-out;
  padding-inline-end: calc(1rem + 9rem * var(--header-shift-progress));
  /* Fade overflowing items out before they slide under the right-side buttons. */
  mask-image: linear-gradient(
    to right,
    black calc(100% - (1rem + 9rem * var(--header-shift-progress))),
    transparent calc(100% + 1rem - 9rem * var(--header-shift-progress))
  );
}

.breadcrumb-row::-webkit-scrollbar {
  display: none;
}

.breadcrumb-row :deep(.p-breadcrumb) {
  flex-shrink: 0;
}

.breadcrumb-row :deep(.p-breadcrumb-list) {
  flex-wrap: nowrap;
}

.breadcrumb-row :deep(.p-breadcrumb-list li) {
  flex-shrink: 0;
  white-space: nowrap;
}

/* Opacity only: the wrapper's transform is bound to the scroll-driven shift. */
.route-loading-enter-active {
  transition: opacity 0.2s ease-out;
}

.route-loading-leave-active {
  transition: opacity 0.15s ease-in;
}

.route-loading-enter-from,
.route-loading-leave-to {
  opacity: 0;
}
</style>
