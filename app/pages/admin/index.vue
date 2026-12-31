<template>
  <div class="pb-12 pt-8 transition-opacity duration-200" :class="{ 'opacity-60 delay-150': switching }" :aria-busy="switching">
    <!-- One view is mounted at a time, so leaving a view stops its polling. Each view awaits its
         first query; this boundary keeps the previous view on screen until the next one resolves
         instead of blanking the page, while `suspensible` lets the page boundary wait on first entry. -->
    <Suspense v-if="can_read && ! access_denied" suspensible @pending="switching = true" @resolve="show_selected_view">
      <component
        :is="views[selected_view].component"
        v-bind="selected_view === 'status' ? { focusStorage: route.query.view === 'storage' } : {}"
        @access-denied="leave_console"
      >
        <template #header="header">
          <header>
            <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-3">
              <h1 class="text-3xl sm:text-4xl">
                {{ views[shown_view].title }}
              </h1>
              <SelectButton
                v-model="selected_view"
                :options="view_options"
                option-label="label"
                option-value="value"
                :allow-empty="false"
                aria-label="控制台视图"
                class="console-switch max-w-full"
                size="small"
              >
                <template #option="{ option }">
                  <span class="whitespace-nowrap"><MyIcon :name="option.icon" class="me-1.5" />{{ option.label }}</span>
                </template>
              </SelectButton>
            </div>
            <MyAdminUpdateFrequency class="mt-4" :poll-seconds="'manual' in header && header.manual ? null : poll_seconds" :updated-at="header.updated_at" />
          </header>
        </template>
      </component>
    </Suspense>
  </div>
</template>

<script setup lang="ts">
import { has_permission } from '@shared/permissions'
import { settings } from '@shared/settings'
import { MyAdminActionsView, MyAdminRunView, MyAdminUsersView } from '#components'

definePageMeta({
  middleware: 'require-admin-auth',
})

useSeoMeta({ robots: 'noindex, nofollow' })

const route = useRoute()
const router = useRouter()
const { user } = useAuth()
const can_read = computed(() => has_permission(user.value, 'admin_access', 'readonly'))
const access_denied = ref(false)

function leave_console() {
  access_denied.value = true
  if (import.meta.client)
    void router.replace('/')
}

watch(can_read, (allowed) => {
  if (! allowed)
    leave_console()
})

const views = {
  users: { title: '用户管理', icon: 'lucide:users', component: MyAdminUsersView, poll: settings.app.admin.pollIntervalSeconds },
  actions: { title: '操作日志', icon: 'lucide:scroll-text', component: MyAdminActionsView, poll: null },
  status: { title: '运行状态', icon: 'lucide:activity', component: MyAdminRunView, poll: settings.app.admin.statusPollIntervalSeconds },
}
type AdminView = keyof typeof views
const view_options = Object.entries(views).map(([value, { title, icon }]) => ({
  value, icon, label: value === 'users' ? '用户' : title,
}))

const selected_view = computed<AdminView>({
  get: () => {
    const view = route.query.view
    if (view === 'tasks' || view === 'storage')
      return 'status'
    return view === 'actions' || view === 'status' ? view : 'users'
  },
  set: (value) => { void router.replace({ query: { ... route.query, view: value === 'users' ? undefined : value } }) },
})

// The switch reflects the choice at once; the title and polling note follow the view actually on screen.
const shown_view = ref(selected_view.value)
const switching = ref(false)
function show_selected_view() {
  switching.value = false
  shown_view.value = selected_view.value
}

const poll_seconds = computed(() => views[shown_view.value].poll)
</script>

<style scoped>
@media (max-width: 639px) {
  .console-switch {
    @apply grid w-full grid-flow-col auto-cols-fr;
  }

  .console-switch :deep(.p-togglebutton) {
    @apply min-w-0;
  }

  .console-switch :deep(.p-togglebutton-content) {
    @apply min-w-0 px-0;
  }
}
</style>
