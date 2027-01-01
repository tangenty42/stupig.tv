export function normalize_stml_line_endings(source: string) {
  return source.replace(/\r\n?/gu, '\n')
}
