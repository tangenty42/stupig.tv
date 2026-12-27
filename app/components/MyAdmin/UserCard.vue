<template>
  <div
    class="card admin-user-card p-5 text-slate-700 dark:text-white"
    :class="selected ? '!border-primary-400 dark:!border-primary-500' : ''"
    @click="emit('toggle-select', user.id)"
  >
    <MyHeightTransition>
      <div class="flex items-start gap-5">
        <div class="shrink-0">
          <OverlayBadge v-if="show_activity" :severity="user.is_online ? 'success' : 'secondary'" class="avatar-online-badge">
            <MyAvatar
              :user="{ id: user.id, username: user.username, avatar_file: user.avatar_file, avatar_version: user.avatar_version }"
              size="large"
              previewable
            />
          </OverlayBadge>
          <MyAvatar v-else :user="user" size="large" previewable />
        </div>

        <div class="min-w-0 flex-1">
          <div class="text-lg font-medium text-slate-900 dark:text-slate-100">
            <span>{{ user.username }}<MyIcon v-if="user.is_verified" name="lucide:badge-check" class="ms-1 text-emerald-500" /></span>
          </div>

          <div class="mt-0.5 text-xs text-slate-500">
            {{ user.phone ? `手机号 ${user.phone}` : '未绑定手机号' }}
          </div>

          <div class="mt-0.5 text-xs text-slate-500">
            UID #{{ user.id }}
          </div>

          <div class="mt-3 flex flex-wrap items-center gap-2">
            <MyBadge v-if="user.is_verified" outlined type="success">
              <span><MyIcon name="lucide:badge-check" class="me-1" />认证</span>
            </MyBadge>
            <MyBadge v-if="user.is_admin" outlined type="warning">
              <span><MyIcon name="lucide:shield-check" class="me-1" />管理员</span>
            </MyBadge>
            <MyBadge v-if="user.is_banned" outlined type="error">
              <span><MyIcon name="lucide:ban" class="me-1" />已封禁</span>
            </MyBadge>
            <MyPermissionBadge v-for="grant in user.permissions" :key="grant.field" :grant="grant" />
          </div>

          <div class="mt-3 flex flex-wrap gap-2">
            <MyBadge outlined type="raw">
              <MyIcon name="lucide:user-plus" class="me-1 shrink-0" aria-hidden="true" />
              {{ relative_time(user.created_at) }} 注册
            </MyBadge>
            <template v-if="show_activity">
              <MyBadge v-if="user.last_login_at" outlined type="raw">
                <MyIcon name="lucide:log-in" class="me-1 shrink-0" aria-hidden="true" />
                {{ relative_time(user.last_login_at) }} 登录
              </MyBadge>
              <MyBadge v-if="user.last_online_at" outlined type="raw">
                <MyIcon name="lucide:activity" class="me-1 shrink-0" aria-hidden="true" />
                {{ relative_time(user.last_online_at) }} 活跃
              </MyBadge>
            </template>
          </div>
        </div>
      </div>

      <div v-if="can_manage" class="mt-4 flex flex-wrap gap-x-2 gap-y-0.5 border-t border-slate-100 pt-4 dark:border-slate-800">
        <NuxtLink target="_blank" :to="profile_link" @click.stop>
          <Button size="small" text label="编辑资料">
            <template #icon>
              <MyIcon name="lucide:square-pen" />
            </template>
          </Button>
        </NuxtLink>

        <Button
          size="small"
          :severity="user.is_banned ? 'success' : 'danger'"
          text
          :loading="disable_pending"
          :disabled="is_self_ban"
          :title="is_self_ban ? '不能封禁自己' : undefined"
          :label="user.is_banned ? '解封' : '封禁'"
          @click.stop="toggle_disabled"
        >
          <template #icon>
            <MyIcon :name="user.is_banned ? 'lucide:circle-check' : 'lucide:ban'" />
          </template>
        </Button>

        <Button size="small" severity="secondary" text :loading="logout_pending" label="强制下线" @click.stop="force_logout">
          <template #icon>
            <MyIcon name="lucide:log-out" />
          </template>
        </Button>

        <Button
          size="small"
          :severity="user.is_verified ? 'secondary' : 'success'"
          text
          :label="user.is_verified ? '修改认证' : '授予认证'"
          @click.stop="toggle_verified"
        >
          <template #icon>
            <MyIcon :name="user.is_verified ? 'lucide:pencil' : 'lucide:badge-check'" />
          </template>
        </Button>

        <Button
          size="small"
          :severity="user.is_admin ? 'secondary' : 'warn'"
          text
          :disabled="is_self_admin_demote"
          :title="is_self_admin_demote ? '不能撤销自己的管理员身份' : undefined"
          :label="user.is_admin ? '撤销管理员身份' : '设为管理员'"
          @click.stop="toggle_admin"
        >
          <template #icon>
            <MyIcon :name="user.is_admin ? 'lucide:shield-off' : 'lucide:shield-check'" />
          </template>
        </Button>

        <Button
          size="small"
          severity="secondary"
          text
          label="修改权限"
          :disabled="user.is_admin"
          :title="user.is_admin ? '管理员拥有全部权限' : undefined"
          @click.stop="edit_permissions"
        >
          <template #icon>
            <MyIcon name="lucide:key-round" />
          </template>
        </Button>
      </div>
    </MyHeightTransition>
  </div>
</template>

<script setup lang="ts">
import type { AdminUser } from '@shared/types/user'
import { useAdminRelativeTime } from '~/features/admin/status'

const props = withDefaults(defineProps<{
  user: AdminUser
  selected?: boolean
  disable_pending?: boolean
  logout_pending?: boolean
  can_manage?: boolean
}>(), {
  can_manage: false,
})

const emit = defineEmits<{
  (e: 'toggle-disabled', user: AdminUser): void
  (e: 'force-logout', user: AdminUser): void
  (e: 'toggle-verified', user: AdminUser): void
  (e: 'toggle-admin', user: AdminUser): void
  (e: 'edit-permissions', user: AdminUser): void
  (e: 'toggle-select', id: number): void
}>()

const { user: auth_user } = useAuth()

const profile_link = computed(() => `/u/${props.user.id}`)

// A snapshot received before a downgrade may still contain another user's activity.
const show_activity = computed(() => props.user.is_online !== null && (props.can_manage || props.user.id === auth_user.value?.id))
const is_self_admin_demote = computed(() => props.user.is_admin && props.user.id === auth_user.value?.id)
const is_self_ban = computed(() => ! props.user.is_banned && props.user.id === auth_user.value?.id)

const relative_time = useAdminRelativeTime()

function toggle_disabled() {
  emit('toggle-disabled', props.user)
}

function force_logout() {
  emit('force-logout', props.user)
}

function toggle_verified() {
  emit('toggle-verified', props.user)
}

function toggle_admin() {
  emit('toggle-admin', props.user)
}

function edit_permissions() {
  emit('edit-permissions', props.user)
}
</script>

<style scoped>
  .admin-user-card {
    @apply mb-4 break-inside-avoid transition-[border-color,box-shadow] motion-reduce:transition-none;
  }

  .admin-user-card:hover {
    box-shadow: theme('boxShadow.md');
  }

  .avatar-online-badge {
    @apply inline-flex leading-none;
  }

  .avatar-online-badge :deep(.p-badge) {
    @apply w-4 h-4;
    inset-block-start: auto;
    inset-block-end: 0;
    inset-inline-end: 0;
    transform: none;
  }
</style>
