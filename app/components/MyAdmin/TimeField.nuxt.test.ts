import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { DOMWrapper } from '@vue/test-utils'
import { expect, it, onTestFinished, vi } from 'vitest'
import TimeField from './TimeField.vue'

mockNuxtImport('useDataSync', () => () => ({ subscribe: () => () => {} }))
vi.mock('~/composables/useApi', () => ({ useApi: () => ({ auth: {} }) }))

it('keeps local edits in the dialog until confirmed and supports clearing', async () => {
  const field = await mountSuspended(TimeField, {
    attachTo: document.body,
    props: { inputId: 'schedule', label: 'schedule', placeholder: 'now', modelValue: new Date(2026, 11, 15, 18, 5) },
    global: { stubs: { transition: false } },
  })
  onTestFinished(() => field.unmount())
  const body = new DOMWrapper(document.body)
  const trigger = field.get<HTMLInputElement>('input#schedule')
  expect(trigger.element.readOnly).toBe(true)
  expect(trigger.element.value).toMatch(/^\(UTC(?:[+-]\d{1,2}(?::\d{2})?)?\) 2026-12-15 18:05$/)
  for (const confirm of [false, true]) {
    await trigger.trigger(confirm ? 'keydown.enter' : 'click')
    await vi.waitFor(() => expect(body.find('#schedule-form .p-datepicker-time-picker').exists()).toBe(true))
    const clear = body.findAll('#schedule-form button').find(b => b.text() === '清除')!
    await clear.trigger('click')
    expect(field.emitted('update:modelValue')).toBeUndefined()
    if (confirm)
      await body.get('#schedule-form').trigger('submit')
    else
      await body.get('.p-dialog-close-button').trigger('click')
    await vi.waitFor(() => expect(body.find('#schedule-form').exists()).toBe(false))
  }
  expect(field.emitted('update:modelValue')).toEqual([[null]])
  await trigger.trigger('click')
  await vi.waitFor(() => expect(body.find('#schedule-form .p-datepicker-time-picker').exists()).toBe(true))
  const before = new Date()
  before.setSeconds(0, 0)
  await body.findAll('#schedule-form button').find(b => b.text() === '此刻')!.trigger('click')
  await body.get('#schedule-form').trigger('submit')
  await vi.waitFor(() => expect(field.emitted('update:modelValue')).toHaveLength(2))
  const selected = field.emitted<[Date]>('update:modelValue')![1]![0]
  expect(+ selected).toBeGreaterThanOrEqual(+ before)
  expect(+ selected).toBeLessThanOrEqual(Date.now())
  expect(+ selected % 60000).toBe(0)
})
