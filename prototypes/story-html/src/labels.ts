export const archiveSpecialLabels: readonly string[] = ['/置顶', '/拉完了', '/NPC', '/人上人', '/顶级', '/夯']

const retiredSpecialLabels = new Set(archiveSpecialLabels.map(label => `#${label.slice(1)}`))

export function isRetiredArchiveLabel(label: string): boolean {
  return retiredSpecialLabels.has(label)
}
