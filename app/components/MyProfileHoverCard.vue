<template>
  <div ref="root_ref" class="relative" @mouseenter="on_enter" @mouseleave="on_leave" @keydown.esc="dismiss">
    <div
      ref="trigger"
      role="button"
      tabindex="0"
      :aria-expanded="open"
      aria-controls="user-hover-menu"
      :aria-label="`用户菜单：${profile.username}`"
      class="flex max-w-[30vw] cursor-pointer items-center rounded-full px-2 py-1 transition sm:hover:bg-[var(--p-content-hover-background)]"
      @click="toggle"
      @keydown.enter.prevent="toggle"
      @keydown.space.prevent="toggle"
    >
      <MyUserIdentity :user="profile" compact-on-mobile class="text-base sm:text-sm" />
    </div>

    <Transition name="fade-down">
      <MyHeightSection
        v-show="open"
        id="user-hover-menu"
        tag="div"
        role="region"
        aria-label="用户菜单"
        class="card absolute right-0 top-full z-20 mt-4 w-72 max-w-[calc(100vw-1rem)] bg-white/90 px-4 pb-3 pt-5 backdrop-blur-lg dark:bg-slate-900/80"
        @click.stop
      >
        <MyUserIdentity :user="profile" previewable class="mb-4 text-base">
          <span class="block text-xs text-slate-500">UID #{{ profile.id }}</span>
        </MyUserIdentity>

        <div class="flex items-center justify-between">
          <div class="flex items-center gap-4">
            <NuxtLink class="text-sm link" :to="profile_link" @click="close">
              <MyIcon name="lucide:user" />
              我的主页
            </NuxtLink>
            <NuxtLink v-if="can_access_admin" class="text-sm link" to="/admin" @click="close">
              <MyIcon name="lucide:settings" />
              控制台
            </NuxtLink>
          </div>
          <Button aria-label="退出登录" class="aspect-square" text severity="secondary" @click="on_logout_click($event)">
            <template #icon>
              <MyIcon name="lucide:log-out" />
            </template>
          </Button>
        </div>
      </MyHeightSection>
    </Transition>
  </div>
</template>

<script setup lang="ts">
import type { LoginUser } from '@/composables/useAuth'
import { has_permission } from '@shared/permissions'

const props = defineProps<{
  profile: LoginUser
}>()

const emit = defineEmits<{
  logout: []
}>()

const { confirm_require } = useMyConfirm()

const open = ref(false)
const root_ref = ref<HTMLElement | null>(null)
const trigger = ref<HTMLElement | null>(null)
let activated = false
let hide_timer: ReturnType<typeof setTimeout> | null = null

const profile_link = computed(() => `/u/${props.profile.id}`)
const can_access_admin = computed(() => has_permission(props.profile, 'admin_access', 'readonly'))

// The confirmation is anchored inside the menu, so the menu has to survive the
// pending confirm: without this it would collapse on the next mouse-leave (or on
// the popup's own outside-click) and leave the popup floating over a hidden
// anchor.
const logout_confirming = ref(false)

function on_logout_click(event: MouseEvent) {
  logout_confirming.value = true
  const release = () => {
    logout_confirming.value = false
  }
  // `reject` covers the cancel button, `onHide` the dismissals that bypass it
  // (outside click, scroll, resize) — accept clears the flag itself.
  confirm_require(event, '确定要退出登录吗？', () => {
    release()
    emit('logout')
  }, { reject: release, onHide: release })
}

function close() {
  if (logout_confirming.value)
    return
  open.value = false
  activated = false
}

function dismiss(event: KeyboardEvent) {
  if (! open.value || logout_confirming.value)
    return
  event.stopPropagation()
  close()
  trigger.value?.focus()
}

function toggle(event: KeyboardEvent | MouseEvent) {
  if (logout_confirming.value || ('repeat' in event && event.repeat))
    return
  // A pointer can enter just before its first tap or click.
  if (activated) {
    close()
    return
  }
  activated = true
  on_enter()
}

function on_enter() {
  if (hide_timer) {
    clearTimeout(hide_timer)
    hide_timer = null
  }
  open.value = true
}

function on_leave() {
  if (logout_confirming.value) {
    return
  }
  hide_timer = setTimeout(() => {
    if (! root_ref.value?.contains(document.activeElement))
      close()
    hide_timer = null
  }, 200)
}

function on_outside(event: Event) {
  if (! open.value || logout_confirming.value) {
    return
  }
  if (root_ref.value && ! root_ref.value.contains(event.target as Node)) {
    close()
  }
}

onMounted(() => {
  document.addEventListener('focusin', on_outside)
  document.addEventListener('mousedown', on_outside)
  document.addEventListener('touchstart', on_outside)
})

onUnmounted(() => {
  if (hide_timer) {
    clearTimeout(hide_timer)
  }
  document.removeEventListener('focusin', on_outside)
  document.removeEventListener('mousedown', on_outside)
  document.removeEventListener('touchstart', on_outside)
})
</script>

<style scoped>
  .fade-down-enter-active {
    transition: all 0.2s ease-out;
  }
  .fade-down-leave-active {
    transition: all 0.1s ease-in;
  }
  .fade-down-enter-from {
    opacity: 0;
    transform: translateY(4px);
  }
  .fade-down-leave-to {
    opacity: 0;
    transform: translateY(4px);
  }
</style>
