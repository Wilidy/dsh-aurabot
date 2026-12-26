import type { CanvasInstance } from './tree.ts'

type Payload = Record<string, any>
type Switches = Pick<CanvasInstance, 'enabled' | 'label'>

export function splitRecord(value: Payload, instance: string) {
  const body = { ...value }
  const switches: Switches = {}
  if (instance) {
    if (!Object.hasOwn(body, 'name')) delete body.id
    if (typeof body.label === 'string') switches.label = body.label
    if (typeof body.enabled === 'boolean') switches.enabled = body.enabled
    delete body.enabled
    delete body.label
  } else {
    delete body.id
    if (body.state) {
      body.state = { ...body.state }
      if (typeof body.state.baseEnabled === 'boolean') {
        switches.enabled = body.state.baseEnabled
        delete body.state.baseEnabled
        body.state.independentBase = true
      } else {
        if (typeof body.state.enabled === 'boolean') switches.enabled = body.state.enabled
        delete body.state.enabled
      }
    }
  }
  return { body, switches }
}

export function joinRecord(body: Payload, row: CanvasInstance) {
  if (row.instance) {
    if (!Object.hasOwn(body, 'name')) body.id = row.instance
    if (row.label !== undefined) body.label = row.label
    if (row.enabled !== undefined) body.enabled = row.enabled
  } else {
    body.id = row.moduleId
    if (body.state?.independentBase) {
      delete body.state.independentBase
      body.state.baseEnabled = row.enabled
    } else if (row.enabled !== undefined) {
      body.state = { ...body.state, enabled: row.enabled }
    }
  }
  return body
}
