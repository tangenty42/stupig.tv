UPDATE content_transfer_sessions SET intent=JSON_REMOVE(intent,'$.sha256','$.source.sha256'), result=JSON_REMOVE(result,'$.sha256')
WHERE JSON_CONTAINS_PATH(intent,'one','$.sha256','$.source.sha256') OR JSON_CONTAINS_PATH(result,'one','$.sha256');
UPDATE content_image_jobs SET intent=JSON_REMOVE(intent,'$.input.sha256'), result=JSON_REMOVE(result,'$.display.sha256','$.original.sha256','$.fallback.sha256')
WHERE JSON_CONTAINS_PATH(intent,'one','$.input.sha256') OR JSON_CONTAINS_PATH(result,'one','$.display.sha256','$.original.sha256','$.fallback.sha256');
UPDATE content_attachments SET image_metadata=JSON_REMOVE(image_metadata,'$.display.sha256','$.original.sha256','$.fallback.sha256'),updated_at=updated_at
WHERE JSON_CONTAINS_PATH(image_metadata,'one','$.display.sha256','$.original.sha256','$.fallback.sha256');
