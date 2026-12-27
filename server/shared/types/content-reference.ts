/** URI destinations, without query/fragment. Null from creates; null to deletes. */
export interface ContentReferenceChange {
  node_id: number
  from: string | null
  to: string | null
  is_folder?: boolean
}
