export const frozen_archive_cutover = '20261130120000_content_html_archive.ts'
export const revised_stml_cutover = '20261130120001_content_stml_archive.ts'
export const https_player_migration = '20261202134000_content_https_player_urls.ts'

// Retired files are no longer shipped, but their completed receipts retain their frozen identities.
export const retired_migrations = new Map([
  ['20261024030000_single_migration_ledger.sql', 'ec2d72df984b0a4b2ccbcf0b053ae2dcbe931b0b30e609b3b0c7e52fcd6e729c'],
  ['20261024210100_content_references.ts', '46a3187bb96e7ecc1a91130cbed3372d76364fde873060cb92d0205f8c668018'],
  ['20261024210200_content_workspace.ts', '89b4db2f71b225500ef1bcedbf8ef859819ca41755ef0f2cf46284095f1a8bc1'],
  ['20261028210100_reference_journal_entries.ts', 'c03f27cc348baf8f3ea47b44039681e518d2eee818afa2838c1749350424dba7'],
  ['20261101133000_content_webp.ts', '7943eba877398996549450222d2d773a77bbc01625641a9fbe09383e12144481'],
  ['20261101143000_retire_legacy_content.ts', '647a6b44fe5d1fe6e05c8e510efca6cdc8eab6e116d7d475ffbb1619f6eec742'],
  [frozen_archive_cutover, 'a5523562ced85933d71fb229d4fc35754b0ae6a287f5f98de4e85ae5c0f3de80'],
  [revised_stml_cutover, '77f3c0602992bf439f159d5bc07ed91158d555e8a5864de380c6b88ea908f38e'],
  [https_player_migration, 'efdadce6e6d5543de1d78f26f9bb8b23b6588fa8b5ff3cc9b26e4451237f2bc6'],
])
export const baseline_migration = '20261204051200_baseline.sql'

// Frozen SQL represented by the baseline. Keep the exact list so a new file cannot be silently covered.
export const baseline_sql_checksums: Readonly<Record<string, string>> = {
  '20261112150000_baseline.sql': 'ad2f61316091cd2ad720f4052f2aac2c363a4b0d66ccf2b5c7f1bfea7b9d895f',
  '20261112160000_account_permission_levels.sql': 'ac4180b7a24dff1f5e2a5622a4c0bb597c276597a73915346ca485265e3b8df5',
  '20261116000000_drop_legacy_attachment_storage.sql': '80c903e1b5000c438a724a3c8288737ee6489d3ee4890c9acebdd1c7f9bd1d59',
  '20261117220000_redaction_files.sql': '7074bd59868a7c10450a13b35ef0d5618c1d7d0f100715470711c4417dd97068',
  '20261123111552_clear_bcrypt_passwords.sql': 'f1cae6b8bdc7b2e3692120ceda1780f627a83961ae14467ef7f746a44d360aef',
  '20261201104609_content_public_html_body.sql': 'ca94233edf5fa954532fa00dc33dbdb54d2567b931a9c30811b419af7083e726',
  '20261201111308_content_body_revision.sql': '45e0eee2c5d082783d475417ce576dc0b7c3a96811cb2e6c3d4db517477ab3db',
  '20261201111309_content_body_revision_trigger.sql': '85f398e067a00bf171ef8cae680cefac43cb65350a3205028b3a0661cac88feb',
  '20261030120000_shared_content_drafts.sql': 'ec633da3528bcb143cfbd8ed80705a263fa6f11542424df220ee051e912dd014',
  '20261028210200_reference_journal_contract.sql': 'ae2c641af8dd68f32e522c870a53d91ef916bc296895d82ed7073490892f07c4',
  '20261028210000_reference_journal_entries.sql': '1db9b34deaaa07df3e141c685a84a15d44cccca5015592a853e471f28ce3d078',
  '20261025170000_storage_audit_cleanup.sql': '3ea30a8d20f889e6098c0105c82dec99b015c450be3860101063e9307120e6c7',
  '20261025160000_storage_audit.sql': '452beb5ba23456116f66ceaafe99d6c0dbcca4a77fc68a4b4c3c6f545b0376f5',
  '20261024210000_content_cutover_state.sql': 'e72b758a45935243c34aa45e12cdd435fb02967a507fd5e1e2f7e8b14c52db11',
  '20261024020000_migration_runs.sql': '39760ce37e584b05c486bb538380aa8cc9e3ab1d6235127cfaa5b00b8e5a4ab0',
  '20261024010000_content_preload.sql': '8f6e72dea24dbd2986eada454dff035084bd303b82326ab3530d9115057ba2e2',
  '20261023170000_content_redacted_variants.sql': '6ff63ef792c382874aed15b9687f704f40dad3caee431678bf84df95a84cce2b',
  '20261021150000_content_sync_outbox.sql': 'dc36e1fde4b52e1da5b1fee348258c30f56244ce2e7ae3cbc2407f64ddb30473',
  '20261019223000_content_read_revision.sql': '94cac9da84da65866c5b64984ba294fd1c8419161d4f2afb6f4cd38184bd3d27',
  '20261019210000_content_object_retirement.sql': 'a1937290003524c8967b1e85922ad9f0dff7b2601bba1e3b7f8a0b0bba89d003',
  '20261016230000_content_upload_images.sql': 'ca45c121958ff78ae7f3caa3240693865bc77348a43a69bc6f3121925a727c0a',
  '20261016220000_content_image_variants.sql': '1b2c17663099f9c8800b12c11e499cbc4e854a37c0e08f68ea676320eb812b15',
  '20261015190000_content_upload_part_grants.sql': '076b2a9459292747a83c6adf142fb667c7ff218c6d8c3e5cfaa0fd35a98bafdc',
  '20261016010000_content_workspace.sql': '68890706ef1f57899ba1987ea0479ddb6c5f85c11bae7c1a44942dda73c379a7',
  '20261015170000_content_transfer_sessions.sql': '5a9c33d689ada42ee98fa57c06411c07ccc414747b568e095bd8d7e6067af34c',
  '20261015143000_content_storage_retirement.sql': 'd9683adc3aede2b6feeb9a813ca07c97c6177fd635e958234f453bda12e84076',
  '20261015140000_content_secret_storage.sql': 'f0b26f97d847985cb606f672f088d376a492b2904676407e369f301632eea6dd',
  '20261014210000_private_content_attachments.sql': 'd7b17d584c8119993e7397fb334dcd6fe0a806e784dbf40ee6c816a9ba27a128',
  '20261014180000_content_reference_journals.sql': '94d5a4929dd84d7cea4c1d45c94035f78d32d83bd2e2082d5c04dfae3e3cf720',
  '20261013131000_content_task_pause.sql': '0c0fff571c758b4927ef8624ec8dd5d381ce4ff28de3694bb341d59e7c09f092',
  '20261013130000_content_task_retries.sql': '100c26d0c9392981305a0b4df2ae6920e3f4cb0e597ffeaff5dfac47424361bb',
  '20261008000000_init_schema.sql': 'e2b16a74b603fe579ab6b832e1664e61680b9f8e45dd64c3fefe218373214853',
  '20261008140000_content_locks.sql': '3ab1b3e673c11a33ba0f9e81756c33114f76f336ff2160faa50d956bf77429e6',
  '20261008160000_content_tasks.sql': 'e0aa6dbd70ad16ed0a4d0010a5e74a92f585af37a9c364c8e39875716c9a9422',
}
