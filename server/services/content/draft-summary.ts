import { splitFrontMatter } from '../../../prototypes/story-html/src/front-matter'

/** Extract a readable title without requiring a complete, publishable draft. */
export function draft_title(prefix: string, complete: boolean) {
  const source = complete ? prefix : prefix.slice(0, prefix.lastIndexOf('\n') + 1)
  const frontMatter = splitFrontMatter(source)
  const title = frontMatter.fields.find(field => field.name === 'title')?.value
  return (typeof title === 'string' && title.trim().slice(0, 120)) || '未命名草稿'
}
