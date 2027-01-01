/** Page URLs only. Attachment storage and the content API have separate namespaces. */
export const story_list_path = '/story'

export function story_path(id: number | string) {
  return `${story_list_path}/${id}`
}

export function story_edit_path(id: number | 'new' | `draft-${string}`) {
  return `${story_path(id)}/edit`
}

export function story_draft_path(id: string) {
  return story_edit_path(`draft-${id}`)
}
