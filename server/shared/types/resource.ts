import type { PolicyDecision as Decision, PolicyKind } from '@shared/policies'

export interface PolicyEdition {
  key: string
  kind: PolicyKind
  title: string
  version: number
  is_current: boolean
}

export interface PolicyDecision extends PolicyEdition {
  id: string
  decision: Decision
  source: string
  at: string
}

export type ResourceRelation = 'created' | 'reused' | 'replayed'
export interface ResourceRef { type: 'policy_decision', id: string, relation: ResourceRelation }
export interface UnavailableResource { type: 'missing' | 'forbidden' }
export type Resource = { type: 'policy_decision', data: PolicyDecision } | UnavailableResource
