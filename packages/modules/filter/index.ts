import { Schema } from '../../../src/core/config/shape/schema.ts'

export const name = '过滤器'
export const version = '1.0.0'
export const scoped = true
export const reusable = true
export const config = Schema.object({ rule: Schema.any().role('filter-rule').title('过滤条件') })
export const usage = '启用后，本组与全部下级分组只接收符合条件的事件。多个过滤器需要同时通过。'

export function apply() {}
