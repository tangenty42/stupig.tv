import type { RowDataPacket } from 'mysql2/promise'
import type { MigrationReadContext } from '../scripts/migration/contract'
import { define_migration } from '../scripts/migration/contract'

async function exists({ db }: MigrationReadContext, table: string, column: string) {
  const [[row]] = await db.execute<RowDataPacket[]>(
    'SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name=? AND column_name=?',
    [table, column],
  )
  return Boolean(row)
}

async function foreign_key({ db }: MigrationReadContext, table: string, reference: string) {
  const [[row]] = await db.execute<RowDataPacket[]>(`SELECT constraint_name AS name FROM information_schema.key_column_usage
    WHERE table_schema=DATABASE() AND table_name=? AND referenced_table_name=? LIMIT 1`, [table, reference])
  return row?.name as string | undefined
}

export default define_migration({
  async plan({ db }) {
    const [[row]] = await db.execute<RowDataPacket[]>(`SELECT COUNT(*) missing FROM account_policy_decisions d
      LEFT JOIN policy_version_settings s ON s.policy_id=d.policy_id AND s.version_id=d.policy_version_id WHERE s.version_id IS NULL`)
    return { summary: '约束协议决定、协议实体与冻结附件的外键，并保存旧关闭来源', blocked: Number(row?.missing) > 0, counts: { missing: Number(row?.missing) } }
  },
  async apply(context) {
    const { db } = context
    if (! await foreign_key(context, 'policies', 'content_entries')) {
      await db.query(`ALTER TABLE policies MODIFY entry_id BIGINT UNSIGNED NOT NULL,
        ADD entry_kind ENUM('story','legal') NOT NULL DEFAULT 'legal',
        ADD CONSTRAINT policy_legal_entry CHECK(entry_kind='legal'),
        ADD CONSTRAINT policy_content_entry FOREIGN KEY(entry_kind,entry_id) REFERENCES content_entries(kind,id)`)
    }
    if (! await foreign_key(context, 'policy_version_settings', 'policies') || ! await exists(context, 'policy_version_settings', 'entry_id'))
      throw new Error('Policy version settings missing the expected legacy constraints')
    if (await foreign_key(context, 'policy_version_settings', 'policies') === 'policy_settings_policy') {
      await db.query(`ALTER TABLE policy_version_settings DROP FOREIGN KEY policy_settings_policy,
        ADD CONSTRAINT policy_settings_entry FOREIGN KEY(policy_id,entry_id) REFERENCES policies(id,entry_id)`)
    }
    const old_decision_fk = await foreign_key(context, 'account_policy_decisions', 'policy_versions')
    if (old_decision_fk) {
      // The catalog value is quoted as an identifier. The constraint cutover is atomic DDL.
      await db.query(`ALTER TABLE account_policy_decisions DROP FOREIGN KEY \`${old_decision_fk.replaceAll('\`', '\`\`')}\`,
        ADD CONSTRAINT decision_policy_content FOREIGN KEY(policy_id,policy_version_id) REFERENCES policy_version_settings(policy_id,version_id)`)
    }
    if (! await exists(context, 'content_story_attachments', 'frozen_at_version'))
      await db.query('ALTER TABLE content_story_attachments ADD COLUMN frozen_at_version INT UNSIGNED NULL')
    if (! await exists(context, 'account_social_privacy', 'visits_legacy_closed_at')) {
      await db.query(`ALTER TABLE account_social_privacy
        ADD visits_legacy_closed_at DATETIME(6) NULL, ADD presence_legacy_closed_at DATETIME(6) NULL`)
    }

    if (! context.checkpoint.value) {
      await context.transaction(async (db) => {
        await db.execute(`UPDATE account_social_privacy SET
          visits_legacy_closed_at=IF(visits=0 AND visits_epoch IS NULL,COALESCE(visits_changed_at,UTC_TIMESTAMP(6)),NULL),
          presence_legacy_closed_at=IF(presence=0 AND presence_epoch IS NULL,COALESCE(presence_changed_at,UTC_TIMESTAMP(6)),NULL)`)
        await context.checkpoint.save(true)
      })
    }
  },
  async verify(context) {
    return Boolean(await foreign_key(context, 'policies', 'content_entries'))
      && Boolean(await foreign_key(context, 'account_policy_decisions', 'policy_version_settings'))
      && await exists(context, 'content_story_attachments', 'frozen_at_version')
      && await exists(context, 'account_social_privacy', 'presence_legacy_closed_at')
  },
})
