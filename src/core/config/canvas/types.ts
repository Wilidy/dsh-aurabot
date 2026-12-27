export interface CanvasGroup {
  sharedRoot?: boolean
  id: string
  parentId: string | null
  label: string
  enabled: boolean
  order: number
}

export interface CanvasInstance {
  id: string
  packageId: string
  moduleId: string
  instance: string
  enabled?: boolean
  label?: string
  groupId: string
  order: number
}

export interface CanvasTree {
  format: 1
  rootId: string
  revision: number
  groups: CanvasGroup[]
  packages: { id: string; name: string }[]
  instances: CanvasInstance[]
}

export interface AddInstance {
  preserveRunningChat?: boolean
  moduleId: string
  groupId: string
  revision: number
  adapter: boolean
}
