import type { AuthUser } from '@server/types/auth'
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import { ApiError } from '@server/errors/ApiError'
import { db } from '@server/lib/db'
import { require_live_session } from './session-authorization'

export async function account_transaction<T>(run: (connection: PoolConnection) => Promise<T>) {
  const connection = await db.getConnection()
  let settled = false
  try {
    await connection.beginTransaction()
    const result = await run(connection)
    await connection.commit()
    settled = true
    return result
  }
  catch (error) {
    await connection.rollback()
    settled = true
    throw error
  }
  finally {
    if (settled)
      connection.release()
    else connection.destroy()
  }
}

interface AccountRow extends RowDataPacket {
  id: number
  is_admin: number
  is_banned: number
}

type AccountWrite<T> = (connection: PoolConnection, target: AccountRow) => Promise<T>

export function with_admin_target<T>(actor: AuthUser, target_id: number, write: AccountWrite<T>) {
  // 代重置密码、换绑等操作即使目标是本人也只能由管理员执行。
  return with_account_target(actor, target_id, true, write)
}

export function with_profile_target<T>(actor: AuthUser, target_id: number, write: AccountWrite<T>) {
  return with_account_target(actor, target_id, actor.id !== target_id, write)
}

function with_account_target<T>(actor: AuthUser, target_id: number, require_admin: boolean, write: AccountWrite<T>) {
  return account_transaction(async (connection) => {
    // 两名管理员可能互相操作。统一按主键顺序锁住双方，等锁后复核操作者，直至目标写入提交。
    const [users] = await connection.execute<AccountRow[]>(
      'SELECT id, is_admin, is_banned FROM users WHERE id IN (?, ?) ORDER BY id FOR UPDATE',
      [Math.min(actor.id, target_id), Math.max(actor.id, target_id)],
    )
    const current = users.find(user => user.id === actor.id)
    if (! current || current.is_banned)
      throw new ApiError(401, '当前登录会话已失效')
    if (require_admin && ! current.is_admin)
      throw new ApiError(403, '权限不足')
    await require_live_session(connection, actor.session_id, actor.token_generation_id, 'update', actor.id)
    const target = users.find(user => user.id === target_id)
    if (! target)
      throw new ApiError(404, '用户不存在', { code: 'ADMIN_TARGET_REJECTED' })
    return write(connection, target)
  })
}
