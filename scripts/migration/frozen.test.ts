import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { baseline_migration, baseline_sql_checksums } from './baseline'
import { build_migration_scripts } from './build'

/**
 * Applied migrations are frozen, byte for byte.
 *
 * `scripts/migration/local.ts` records a sha256 of each migration file it applies (or
 * baselines) and refuses to run when a recorded file no longer matches — the
 * mismatch means the schema a database actually has may differ from the chain
 * that claims to describe it. Nothing else catches this before production: CI
 * replays the chain on a fresh database, which records the *current* bytes, so
 * an edit to an applied file passes every check and then crash-loops the
 * container at startup. That is exactly how `20261008000000_init_schema.sql`
 * went down on 2026-10-09, from a comment-only edit.
 *
 * So the hashes below are pinned. A diff in this file means someone changed an
 * applied migration: undo the change rather than updating the pin. (The one
 * legitimate reason to touch a recorded row is a line-ending artifact — see
 * `.github/instructions/migrations.instructions.md` — and that does not change
 * the file's content, so it does not change this list.)
 *
 * Adding a migration: add its sha256 in the same commit. The hash is computed
 * over the LF form of the file, which is what `.gitattributes`
 * (`* text=auto eol=lf`) puts in the blob and therefore what the Linux
 * container reads. Line endings are normalised here on purpose: a Windows
 * working tree can hold a *stale* CRLF copy from before `.gitattributes`
 * existed, and that copy's hash is not what any deployment sees.
 */
const frozen_migrations: Record<string, string> = {
  ... baseline_sql_checksums,
  '20261217030000_remove_legacy_privacy_counts.sql': '988741ed859a8698e2294f2a363ae9618f07c2a3defc8d2d008522f59bc345b8',
  '20261218000000_story_access.sql': '865f4b6b180a19c8c7f7cd764cafdeb8296dea96be851f34ddf06205c1a08582',
  '20261219000000_notice_deferred.sql': 'd8d2fcdfbdb0b9becc67b82e9d0959d840d378aa9c899db676c42d0bfa4436e0',
  '20261219010000_action_resources.sql': '974041223c9b3204588c9f9d2439561b8cdb7769b6dd60fcde3207693ebbea25',
  '20261219020000_action_resource_audit.sql': 'bd7356d69a612b6423e69b636e1e9c987663acef39b48795867c07e5e701354b',
  '20261219030000_action_resource_relation.sql': 'a82080133e4c0808f3ecb7d60103796cd4a4b1bd015e1477a162c1db21db2de8',
  '20261219040000_action_resource_read_result.sql': 'fbd533f59ecb75e6687a2b2cd202fe55e67d5e05c7e1c51f716deb44bd093842',
  '20261219050000_story_action_resources.sql': '22ae7ec808e6b7ec2d5dbd36d613f73356f545341fcefaffb6ef5f1c552d3b19',
  '20261220000000_legal_action_codes.sql': '934361da963ac28e2921cc5ef92604e88c0107186b1c9494522ab3ab311db14d',
  '20261220010000_action_users.sql': 'baeab0527618d1ee8d031dd69fca4d436782732dfb662dc577b55631114b84c7',
  '20261220030000_action_targets.sql': 'ad6fb23ae35b596d02a0b6f0b4c8bfd4c630294bfec3a28ed4d1fb6b19961834',
  '20261220144500_session_access_audit.sql': '17f7e23be6f7f3dc4250da6a4fbc90137632e5c9422f01270fff56ded0620aed',
  '20261220154300_action_audit_timeline.sql': '0031f59ec0a743d7c70c58ff24bb0393be6ee547e82d4d23c07f779b4bb75e85',
  '20261220163300_retire_action_detail_audit.sql': '2f70d8a3468f4875d86a13eeee853b4607563934843a04c209613cb3e9480173',
  '20261220175300_action_search_audit.sql': '951e5b32b9c223e7786202c4d9e909d8f3e73d0197b92b14719829f4c1873e93',
  '20261220180900_retire_decision_query.sql': '8797a6719f43433bae570905dfc7dae84e041957d3efd13db9d8d1fc717719a9',
  '20261221092500_retire_policy_options.sql': '045358e40200dcff46fb3b2fa3f62eb23f7e75fdb472438255bb447590fa2409',
  '20261221092900_retire_legacy_policy_options.sql': '35a34c751ca41e33f793e95f6a21db8533e18bce667daab4e9565d0ca258dc16',
  '20261221100000_retire_attachment_receipts.sql': '8b00eb6586fffaa85a0b6295cc9712d09c5111e2c220f5b36540a27b5fa17be5',
  '20261221100100_retire_attachment_bytes.sql': 'c0d80bb177643e14798f9b68d054f8b13f1d05f70dce8e1642691ba9a4066902',
  '20261221100200_retire_transfer_bytes.sql': '840630e150e6ddbc176c7e416993f41ce89c3ce5524ba1222d0d08de19958e5b',
  '20261221100300_retire_migration_bytes.sql': '0252fe3499b9844745457e3e4d59542d181c3cc338f148f413dc97ef10c10107',
  '20261227000100_retire_transfer_reserved_path.sql': 'b563191c8d45967c7f665b764e6a453e6ef2b46e5ae1095d08812eff4380d819',
  '20261229070000_phone_access_audit.sql': '0ae0ab786aeef7e452214a86a2a588c64da9178c56f26c229a712e8264f79934',
  '20261217020000_policy_legacy_notes.sql': 'd1fcfe505d056cf15275077a196f598ec1f30914f0aa97bb5c518a01ded22429',
  '20261217010000_policy_publication_note.sql': '1626144e0168b5b8ff47759ae38f93d0be2fed4e5e666edeacfff95266b02a12',
  '20261214020000_social_privacy.sql': 'cf565b1a94fdcb54700b91d7b25b9e86e02c79d873833e472608cb15008cbc03',
  '20261214030000_auth_device_limits.sql': '6ad97373eed7f1e25e5f72a089687f9c3bab99574340bd1b4c313f0d513df20f',
  '20261214040000_action_logs.sql': 'cfb19bf38fc3e2bbd490ffb0f0a44f1d0417e7e05ce9dbc466503fc3785f39dc',
  '20261214100000_policies.sql': 'ac8ff63fa9a704e2429bcc26faf8af51b12dd890779bdfa493a6db5f0ed4db7c',
  '20261214120000_content_engine.sql': '66a07451d928196ec1f3620bc17334e1d495ccf66cdabb4202e1971913193f0c',
  '20261214060000_action_search_audit.sql': 'bff8f2d2ecf0bf98af452db1f4765ef98a77784a9b78909edc959609a6128f3d',
  '20261214050000_retire_action_limits.sql': '67d9b138b8e8100f74e231f53e6c420dfc0cb5d8278daa39f340c14d2c1d8198',
  '20261214010000_device_observation_consents.sql': '071e8e2e98fdcca3b2f57901d1b45975536d3673249b5bd1e5c35c699f7f0318',
  '20261211102900_create_content_story_visits.sql': 'eb6e05206403623926393d3144066358f16c76f708a766942d1c506aaacfdd29',
  [baseline_migration]: 'c21db973446a8d339a6c15620b34c88c6cdc0b6effc2b4751e9a13696dd73e40',
}

const migrations_dir = resolve(import.meta.dirname, '../../migrations')
// Pin the bundled dependency closure, not just the entry file. Add each TS artifact digest here.
const frozen_scripts: Record<string, string> = {
  '20261204152700_retire_legacy_redaction.ts': 'b2230531b532c6715a60f5faea7773d9506df877b49786e9e147b573a7bc81a3',
  '20261205054400_retire_webp_migration_details.ts': 'e733c971bde4aaaac6829f718bffa85ef0b905eebff166c80e404cc037a697d1',
  '20261211055749_drop_cover_label.ts': 'b7896a6d118bd9576866d7e6a9178c0f8b014058ab5d34865fde69ee39d246be',
  '20261214110000_story_reference_scheme.ts': 'dd181dc8456deae76db2a1078c9546ad2dbb7a3a08305569eefc52aacb8d39bf',
  '20261214130000_content_engine_backfill.ts': '0f4c4349af0f030f37391af46c9a63f8261e00fb0c09cf42f17d456c45581abc',
  '20261214140000_content_engine_constraints.ts': 'd4ee1ebce2acb907b8a4d56ba786cf2439aecad7625e59d19e46f0465ba973cd',
  '20261214150000_content_engine_cutover.ts': 'dd9cb4e138709c4e0b0449091b7cdfde32c3ee7d208f0b2c77bf2133f9deb3cf',
  '20261214160000_content_reference_index.ts': '47ae8b2868764503b71b8b7ca43689e48a915e9f34a88f4fd3c452d8cfeaf91b',
  '20261214170000_policy_body_evidence.ts': '78fed1fd71f0282ee55b6ff34d9fb0542935f7cbd4a6fa66cba501194ccc516d',
  '20261214180000_stml_id_references.ts': '55d5056290c2392f3315c19b6b219f9b9a434c3575855a3acce5ff28e6114bde',
  '20261217000000_story_description.ts': '5145766923ef7c2f84ed1b0e83e3dbfadf4f5f9a0c082328ed34e59c607c51d6',
  '20261221003000_content_card.ts': '4feeb26672a61f805921d57bfe799e50a375a5f29ff4e24886fe296e654d9a01',
  '20261226000000_retire_story_markdown.ts': '1a17cd006f1d8a3a297352f131da57b3d1b483e1f4c074b5fe0677b4c4ee47e9',
  '20261227000000_retire_story_snapshots.ts': 'eed5ff396c0430aa28db4dd02cc025a0e592ec4be0e32799dd858fa819c91d46',
  '20261227000200_retire_story_legacy_fields.ts': '98874c04e4ac290604ec7a453b928fccb51718afef37f6fceed74d65aaf4a1a7',
  '20261227000300_retire_attachment_legacy_fields.ts': '4a4cfc5c5eed53946a39e7a795c3fe9c2bee3a666bb87256054f861b14891143',
  '20261227000400_retire_policy_snapshots.ts': 'a012aaf1c6279f7d0a161986f7f2bbcc62902ea0456195af8e0c4a9afd427a91',
  '20261227000500_retire_policy_deferred.ts': '418c859b5db411e263991da6262f18403f4a0db2427ee9f629ef94537f4f95ac',
}

function canonical_sha256(filename: string) {
  const content = readFileSync(resolve(migrations_dir, filename), 'utf-8').replaceAll('\r\n', '\n')
  return createHash('sha256').update(content).digest('hex')
}

describe('frozen migrations', () => {
  it('脚本及其依赖产物未改动，新增脚本也必须显式冻结', async () => {
    const manifest = await build_migration_scripts(migrations_dir, resolve(import.meta.dirname, '../../.nuxt/frozen-migration-scripts'))
    const scripts = (JSON.parse(readFileSync(manifest, 'utf8')) as { scripts: { filename: string, checksum: string }[] }).scripts
    expect(Object.fromEntries(scripts.map(item => [item.filename, item.checksum]))).toEqual(frozen_scripts)
  })
  it('已应用的迁移字节未变（改动会让容器启动失败）', () => {
    const changed = Object.entries(frozen_migrations)
      .filter(([filename, checksum]) => canonical_sha256(filename) !== checksum)
      .map(([filename, checksum]) => `${filename}：记录 ${checksum}，实际 ${canonical_sha256(filename)}`)

    expect(changed).toEqual([])
  })

  // 未列入清单的文件等于没被守住，所以新增迁移必须同时补上 hash，而不是只加文件。
  it('migrations/ 里每个迁移都在冻结清单中', () => {
    const files = readdirSync(migrations_dir).filter(name => name.endsWith('.sql')).sort()

    expect(files).toEqual(Object.keys(frozen_migrations).sort())
  })
})
