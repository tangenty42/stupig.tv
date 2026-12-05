import { router } from '@server/trpc/init'
import { admin_router } from '@server/trpc/routers/admin'
import { auth_router } from '@server/trpc/routers/auth'
import { content_router } from '@server/trpc/routers/content'
import { presence_router } from '@server/trpc/routers/presence'
import { profile_router } from '@server/trpc/routers/profile'

export const app_router = router({
  admin: admin_router,
  auth: auth_router,
  content: content_router,
  presence: presence_router,
  profile: profile_router,
})

export type AppRouter = typeof app_router
