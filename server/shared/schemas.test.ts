import { expect, it } from 'vitest'
import { form_schema } from './schemas'

it.each([
  ['0123', false], ['9876', false],
  ['7890', true], ['8901', true], ['9012', true],
  ['0987', true], ['1098', true], ['2109', true],
] as const)('checks %s without wrapping decimal sequences when setting a password', (digits, allowed) => {
  const password = `Xa!${digits}m`
  const input = { new_password: password, confirm_new_password: password }
  expect(form_schema.register.shape.password.safeParse(password).success).toBe(allowed)
  expect(form_schema.profile_set_initial_password.safeParse(input).success).toBe(allowed)
  expect(form_schema.profile_operate_password_reset.safeParse(input).success).toBe(allowed)
  expect(form_schema.login_with_password.safeParse({ username_or_phone: 'test', password }).success).toBe(true)
})
