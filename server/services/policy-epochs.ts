import { current_content_version } from './content/versions/selection'

export function epoch(key: 'story_visits' | 'presence') {
  return `(SELECT ps.confirmation_epoch FROM content_entries pe JOIN policy_version_settings ps ON ps.version_id=${current_content_version('pe.id')}
    WHERE pe.kind='legal' AND pe.\`key\`='${key}')`
}
