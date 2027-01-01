UPDATE policy_version_settings
SET legacy_signing_material = JSON_REMOVE(legacy_signing_material, '$.options')
WHERE JSON_CONTAINS_PATH(legacy_signing_material, 'one', '$.options');

ALTER TABLE policy_version_settings DROP COLUMN answer_options;
