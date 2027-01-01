<template>
  <MyDialog
    v-model:visible="visible"
    :pending="auth.locked.value"
    panel_class="max-w-[28rem] [&_.my-height-transition]:overflow-y-clip"
    header="登录 / 注册"
    @after-hide="offer_password_setup"
  >
    <template #header>
      <div class="flex items-center gap-3">
        <MyIcon name="stupig:stupig-regular" mode="svg" class="h-10 w-auto text-black dark:text-white" role="img" aria-label="Stupig Logo" :aria-hidden="false" />
        <div>
          <p class="text-lg font-semibold">
            登录 / 注册
          </p>
          <p class="text-sm text-slate-500 dark:text-slate-400">
            忘账号密码者，皆蠢猪耶？
          </p>
        </div>
      </div>
    </template>

    <Tabs v-model:value="mode" style="--p-tabs-tabpanel-padding: 0;">
      <TabList>
        <Tab value="login">
          <MyIcon name="lucide:user-check" class="me-1" />
          登录
        </Tab>
        <Tab value="register">
          <MyIcon name="lucide:circle-plus" class="me-1" />
          注册
        </Tab>
      </TabList>

      <TabPanels>
        <TabPanel value="login">
          <div class="mt-2">
            <SelectButton
              v-model="login_method"
              :options="login_method_options"
              option-label="label"
              option-value="value"
              :allow-empty="false"
              class="pt-1"
              size="small"
            />

            <Transition name="auth-fade" mode="out-in">
              <KeepAlive>
                <Form
                  v-if="login_method === 'password'"
                  id="login-password-form"
                  key="login-password"
                  ref="password_login_form"
                  :resolver="password_login_resolver"
                  :initial-values="form_default.login_with_password"
                  :validate-on-value-update="true"
                  :validate-on-blur="true"
                  @submit="submit_password_login"
                >
                  <div class="grid gap-4 pt-6">
                    <MyFormField v-for="field in password_login_fields" :key="field.name" v-bind="field" />
                  </div>
                </Form>

                <Form
                  v-else
                  id="login-phone-form"
                  key="login-phone"
                  ref="phone_login_form"
                  :resolver="phone_login_resolver"
                  :initial-values="form_default.login_with_phone"
                  :validate-on-value-update="true"
                  :validate-on-blur="true"
                  @submit="submit_phone_login"
                >
                  <div class="grid gap-4 pt-6">
                    <MyFormField v-for="field in phone_login_fields" :key="field.name" v-bind="field" />

                    <MyFormField
                      name="otp"
                      as="InputOtp"
                      label="手机验证码"
                      :otp-send="{ sendHandler: () => send_otp('login'), targetPhone: login_phone, targetFieldName: 'phone', purpose: 'login' }"
                    />
                  </div>
                </Form>
              </KeepAlive>
            </Transition>
          </div>
        </TabPanel>

        <TabPanel value="register">
          <Transition name="auth-fade" mode="out-in">
            <KeepAlive>
              <div
                v-if="availability !== 'open'" :key="availability === 'checking' ? 'checking' : 'unavailable'"
                class="flex min-h-44 flex-col items-center justify-center gap-4 py-8 text-center text-sm text-muted-color"
                :role="availability === 'checking' ? undefined : 'status'"
              >
                <MyLoading v-if="availability === 'checking'" compact label="正在检查注册状态" />
                <template v-else>
                  <p>{{ availability === 'closed' ? '注册功能尚未开放，你先别急！' : '暂时无法读取用户协议，请重试' }}</p>
                  <Button label="重试" :loading="checking_registration" @click="check_registration">
                    <template #icon>
                      <MyIcon name="lucide:refresh-cw" />
                    </template>
                  </Button>
                </template>
              </div>
              <Form
                v-else
                id="register-form"
                key="register"
                ref="register_form"
                :resolver="register_resolver"
                :initial-values="form_default.register"
                :validate-on-value-update="true"
                :validate-on-blur="true"
                @submit="submit_register"
              >
                <fieldset class="grid min-w-0 gap-2.5 sm:gap-4 sm:pt-2" :disabled="loading_terms || auth.pending.value">
                  <MyFormField v-for="field in register_fields_top" :key="field.name" v-bind="field" />

                  <MyFormField
                    name="otp"
                    as="InputOtp"
                    label="手机验证码"
                    :otp-send="{ sendHandler: () => send_otp('register'), targetPhone: register_phone, targetFieldName: 'phone', purpose: 'register' }"
                  />

                  <MyFormField v-for="field in register_fields_bottom" :key="field.name" v-bind="field" />
                </fieldset>
              </Form>
            </KeepAlive>
          </Transition>
        </TabPanel>
      </TabPanels>
    </Tabs>

    <template v-if="mode === 'login' || terms" #footer>
      <div class="w-full space-y-3" :class="{ 'max-sm:space-y-1': mode === 'register' }">
        <div class="text-xs text-right text-muted-color py-2 leading-5" :class="{ 'max-sm:py-1 max-sm:leading-4': mode === 'register' }">
          <p>
            {{ action_text }}过程中，
          </p>
          <p>
            我们可能会收集你的必要信息以进行{{ observation ? '『设备识别』' : '『安全检查』' }}
          </p>
          <p>
            详见<NuxtLink class="link" target="_blank" to="/legal/privacy/latest">
              《隐私政策》
            </NuxtLink>和<NuxtLink class="link" target="_blank" to="/legal/cookies/latest">
              《Cookie 政策》
            </NuxtLink>
          </p>
          <p v-if="mode === 'register' && terms">
            注册即表示你同意<NuxtLink class="link" target="_blank" :to="`/legal/terms/${terms.version}`">
              《用户协议》第 {{ terms.version }} 版
            </NuxtLink>
          </p>
        </div>
        <div class="flex justify-end">
          <Button
            type="submit" :form="mode === 'register' ? 'register-form' : `login-${login_method}-form`"
            :label="mode === 'register' ? '同意并注册' : '立即登录'"
            :loading="loading_terms || auth.pending.value" :disabled="loading_terms || auth.locked.value"
          >
            <template #icon>
              <MyIcon name="lucide:check" />
            </template>
          </Button>
        </div>
      </div>
    </template>
  </MyDialog>

  <MyDialog
    v-model:visible="password_setup_visible"
    header="设置密码"
    :pending="auth.password_setup_pending.value"
  >
    <Form
      id="password-setup-form"
      :resolver="password_setup_resolver"
      :initial-values="form_default.profile_set_initial_password"
      :validate-on-value-update="true"
      :validate-on-blur="true"
      @submit="submit_initial_password"
    >
      <div class="grid gap-4 pt-2">
        <MyFormField name="new_password" input-id="password-setup-new" label="新密码" as="Password" autocomplete="new-password" />
        <MyFormField name="confirm_new_password" input-id="password-setup-confirm" label="确认新密码" as="Password" autocomplete="new-password" no-paste />
      </div>
    </Form>

    <template #footer>
      <Button
        type="submit"
        form="password-setup-form"
        label="设置密码"
        :loading="auth.password_setup_pending.value"
        :disabled="auth.password_setup_pending.value"
      >
        <template #icon>
          <MyIcon name="lucide:check" />
        </template>
      </Button>
    </template>
  </MyDialog>
</template>

<script setup lang="ts">
import type { FormInstance, FormSubmitEvent } from '@primevue/forms'
import { Form } from '@primevue/forms'
import { zodResolver } from '@primevue/forms/resolvers/zod'
import { form_default, form_schema } from '@shared/schemas'
import { get_error_status } from '~/composables/useApi'
import { useAccountAuthFlow } from '~/features/account/auth'
import { random_uuid } from '~/utils/random'

const emit = defineEmits<{ 'setting-password': [value: boolean] }>()
const visible = defineModel<boolean>('visible', { default: false })
const { thirdsword } = useRuntimeConfig().public
const observation = thirdsword?.appId ? thirdsword : null
const auth = useAccountAuthFlow(observation)
const api = useApi()
const toast = useMyToast()
const terms = shallowRef<Awaited<ReturnType<typeof api.policies.getPublic.query>>>()
let attempt = 0
const mode = ref<'login' | 'register'>('login')
const availability = ref<'checking' | 'open' | 'closed' | 'failed'>('checking')
const checking_registration = ref(false)
const loading_terms = ref(false)
watch([visible, mode], ([open, tab]) => {
  // Keep the availability check across tabs, but cancel a pending submission.
  if (! open || loading_terms.value) {
    attempt ++
    loading_terms.value = false
  }
  if (! open) {
    terms.value = undefined
    availability.value = 'checking'
    checking_registration.value = false
  }
  else if (tab === 'register' && availability.value !== 'open') {
    void check_registration()
  }
})
async function check_registration() {
  if (checking_registration.value)
    return
  const id = ++ attempt
  checking_registration.value = true
  try {
    const current = await api.policies.getPublic.query({ key: 'terms' })
    if (id === attempt) {
      terms.value = current
      availability.value = 'open'
    }
  }
  catch (error) {
    if (id === attempt)
      availability.value = get_error_status(error) === 404 ? 'closed' : 'failed'
  }
  finally {
    if (id === attempt)
      checking_registration.value = false
  }
}
const login_method = ref<'password' | 'phone'>('password')
const action_text = computed(() => mode.value === 'register' ? '发送验证码和注册' : login_method.value === 'phone' ? '发送验证码和登录' : '登录')
const password_setup_visible = ref(false)
const setup_user_id = ref<number | null>(null)

const password_login_resolver = zodResolver(form_schema.login_with_password)
const phone_login_resolver = zodResolver(form_schema.login_with_phone)
const register_resolver = zodResolver(form_schema.register)
const password_setup_resolver = zodResolver(form_schema.profile_set_initial_password)

const password_login_fields = [
  { name: 'username_or_phone', label: '用户名，或手机号', icon: 'lucide:user', autocomplete: 'username' },
  { name: 'password', label: '密码', as: 'Password' as const, autocomplete: 'current-password' },
]
const phone_login_fields = [
  { name: 'phone', label: '手机号', as: 'Phone' as const, autocomplete: 'tel' },
]
const register_fields_top = [
  { name: 'username', label: '用户名', icon: 'lucide:user', autocomplete: 'username' },
  { name: 'phone', label: '手机号', as: 'Phone' as const, autocomplete: 'tel' },
]
const register_fields_bottom = [
  { name: 'password', label: '密码', as: 'Password' as const, autocomplete: 'new-password' },
  { name: 'confirm_password', label: '确认密码', as: 'Password' as const, autocomplete: 'new-password', noPaste: true },
]
const login_method_options = [
  { label: '密码登录', value: 'password' },
  { label: '手机验证码登录', value: 'phone' },
]

const password_login_form = ref<FormInstance>()
const phone_login_form = ref<FormInstance>()
const register_form = ref<FormInstance>()
const login_phone = computed(() => String(phone_login_form.value?.getFieldState('phone')?.value || ''))
const register_phone = computed(() => String(register_form.value?.getFieldState('phone')?.value || ''))

watch(visible, (is_visible) => {
  if (! is_visible) {
    password_login_form.value?.reset()
    phone_login_form.value?.reset()
    register_form.value?.reset()
  }
})

async function send_otp(target: 'login' | 'register') {
  await auth.send_otp(target === 'login' ? login_phone.value : register_phone.value, target)
}

async function submit_password_login(event: FormSubmitEvent) {
  if (event.valid && await auth.login_with_password(form_schema.login_with_password.parse(event.values))) {
    visible.value = false
  }
}

async function submit_phone_login(event: FormSubmitEvent) {
  if (! event.valid) {
    return
  }
  const result = await auth.login_with_phone(form_schema.login_with_phone.parse(event.values))
  if (result) {
    setup_user_id.value = result.needs_password_setup && result.user.id === auth.user.value?.id ? result.user.id : null
    emit('setting-password', setup_user_id.value !== null)
    visible.value = false
  }
}

function offer_password_setup() {
  if (setup_user_id.value !== null && auth.user.value?.id === setup_user_id.value)
    password_setup_visible.value = true
}

async function submit_initial_password(event: FormSubmitEvent) {
  const target = setup_user_id.value
  if (event.valid && target !== null && target === auth.user.value?.id
    && await auth.set_initial_password(target, form_schema.profile_set_initial_password.parse(event.values)) && target === setup_user_id.value) {
    password_setup_visible.value = false
  }
}

async function submit_register(event: FormSubmitEvent) {
  const shown = terms.value
  if (! event.valid || ! shown || mode.value !== 'register' || auth.locked.value || loading_terms.value)
    return
  const values = form_schema.register.parse(event.values)
  const id = ++ attempt
  loading_terms.value = true
  try {
    const current = await api.policies.getPublic.query({ key: 'terms' })
    if (id !== attempt)
      return
    if (current.id !== shown.id || current.content_hash !== shown.content_hash) {
      terms.value = current
      toast.info('用户协议已更新，请阅读新版后再确认注册')
      return
    }
  }
  catch {
    if (id === attempt)
      toast.error(new Error('暂时无法取得生效的用户协议，请稍后重试'))
    return
  }
  finally {
    if (id === attempt)
      loading_terms.value = false
  }
  const result = await auth.register({ ... values, terms: { accepted: true, version_id: shown.id, content_hash: shown.content_hash, submission_id: random_uuid() } })
  if (result && 'account_created' in result) {
    mode.value = 'login'
  }
  else if (result) {
    visible.value = false
  }
}
watch(() => auth.user.value?.id, (id) => {
  if (setup_user_id.value !== null && id !== setup_user_id.value) {
    setup_user_id.value = null
    if (password_setup_visible.value)
      password_setup_visible.value = false
    else emit('setting-password', false)
  }
})

watch(password_setup_visible, (value) => {
  if (! value)
    setup_user_id.value = null
  emit('setting-password', value)
})
</script>

<style scoped>
  /* Vertical translation would extend the dialog's scroll area mid-transition. */
  @media (prefers-reduced-motion: no-preference) {
    .auth-fade-enter-active {
      transition: opacity 0.2s ease-out;
    }

    .auth-fade-leave-active {
      transition: opacity 0.1s ease-out;
    }

    .auth-fade-enter-from,
    .auth-fade-leave-to {
      opacity: 0;
    }
  }
</style>
