import { ApiError } from '@server/errors/ApiError'
import { db } from '@server/lib/db'
import { redemption_seconds } from '@server/lib/observation-proof'

// An INSERT with a unique nonce spends the challenge once across all workers,
// even if credential verification later fails or the provider times out.
export async function consume_challenge(nonce: string) {
  try {
    await db.execute(
      'INSERT INTO auth_challenge_redemptions (nonce, expires_at) VALUES (UUID_TO_BIN(?), TIMESTAMPADD(SECOND, ?, UTC_TIMESTAMP(3)))',
      [nonce, redemption_seconds],
    )
  }
  catch (error) {
    if ((error as { code?: string }).code === 'ER_DUP_ENTRY')
      throw new ApiError(403, '安全验证已使用，请重试')
    throw error
  }
}
