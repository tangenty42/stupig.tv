export function avatar_url(static_url: (path: string) => string, file: string | null, version: string | null = null) {
  // `?version=` (the object ETag) busts the immutable cache when a new avatar
  // overwrites the same fixed object key; legacy token-named files pass null.
  if (! file)
    return null
  const query = version ? `?version=${encodeURIComponent(version)}` : ''
  return static_url(`oss://avatar/${encodeURIComponent(file)}${query}`) || null
}
