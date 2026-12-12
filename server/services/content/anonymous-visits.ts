import { settings } from '@shared/settings'

interface Entry {
  pending: number
  committed: boolean
  expiry?: NodeJS.Timeout
  time: number
}

export function create_visit_limit(policy = settings.app.content.story.anonymousVisits) {
  // Each bucket is bounded by its own quota. Never evict live entries to admit
  // another source. A single capacity covers both kinds of bucket.
  const buckets = new Map<string, Map<string, Entry>>()
  let size = 0
  const short = policy.shortWindowSeconds * 1000
  const long = policy.longWindowSeconds * 1000

  function reserve(key: string, device: string, lifetime: number) {
    const bucket = buckets.get(key) ?? new Map<string, Entry>()
    let entry = bucket.get(device)
    if (! entry) {
      entry = { pending: 0, committed: false, time: performance.now() }
      bucket.set(device, entry)
      buckets.set(key, bucket)
      size ++
    }
    const current = entry
    current.pending ++

    function remove() {
      bucket.delete(device)
      if (! bucket.size)
        buckets.delete(key)
      size --
    }

    return (inserted: boolean) => {
      current.pending --
      if (inserted) {
        current.committed = true
        current.time = performance.now()
        clearTimeout(current.expiry)
        current.expiry = setTimeout(() => {
          if (current.pending === 0)
            remove()
          else
            current.committed = false
        }, lifetime).unref()
      }
      if (! current.pending && ! current.committed)
        remove()
    }
  }

  return async (source: string, story: number, device: string, insert: () => Promise<boolean>) => {
    const key = `${source}:${story}`
    const visits = buckets.get(key)
    const devices = buckets.get(source)
    const known = devices?.has(device)
    if (visits?.has(device) || size + (known ? 1 : 2) > policy.maxEntries
      || (! known && (devices?.size ?? 0) >= policy.shortSiteLimit)) {
      return
    }
    if (visits) {
      const cutoff = performance.now() - short
      if (visits.size >= policy.longStoryLimit
        || [... visits.values()].filter(entry => entry.pending || entry.time > cutoff).length >= policy.shortStoryLimit) {
        return
      }
    }

    // Reserve both quotas before yielding. Concurrent reads of different stories
    // share one site slot, even if the first insert eventually fails.
    const finish_story = reserve(key, device, long)
    const finish_site = reserve(source, device, short)
    let inserted = false
    try {
      inserted = await insert()
    }
    finally {
      finish_story(inserted)
      finish_site(inserted)
    }
  }
}

export const admit_visit = create_visit_limit()
