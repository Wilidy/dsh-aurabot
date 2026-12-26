import type { ElementFactory } from './platform.js'
import type Schemastery from '@deepseek-ai/schemastery'

export interface BotSelection {
  adapterId: string
  platform: string
  selfId: string
}
export interface ChannelSelection extends BotSelection {
  type: 'private' | 'group' | 'channel'
  channelId: string
  guildId?: string
}

export type SchemaField<T = any> = Schemastery<any, T, any>
export type SchemaFactory = typeof Schemastery

export interface SwitchValue<T> {
  $switch: {
    branches: Array<{ case: { $eq: [{ $: string }, string | number | boolean] }; then: T }>
    default: T
  }
}

export interface ValidateResult<T> {
  ok: boolean
  value?: T
  error?: string
}

export declare const h: ElementFactory
export declare const Schema: SchemaFactory
export declare function isSchema(value: unknown): value is SchemaField
export declare function schemaDefaultValue(schema: SchemaField): unknown
export declare function schemaDefaults(schema: SchemaField): Record<string, unknown>
export declare function schemaToSettings(
  schema: SchemaField,
  prefix?: string,
): Record<string, unknown>[]
export declare function schemaToField(schema: SchemaField, key: string): Record<string, unknown>
export declare function schemaToJSONSchema(schema: SchemaField): Record<string, any>
export declare function validateSchema<T = unknown>(
  schema: SchemaField<T>,
  input: unknown,
  checkPath?: (path: string, options: { filters?: string[]; allowCreate?: boolean }) => void,
  mode?: 'complete' | 'draft',
): ValidateResult<T>
export declare function resolveComputed<T>(value: T | SwitchValue<T>, session: object): T

declare global {
  namespace Schemastery {
    interface Meta<T = any> {
      title?: string
      visibleWhen?: string
      requiredUnless?: string[]
      path?: { filters?: string[]; allowCreate?: boolean }
      dynamic?: { refresh?: string; dependencies?: string[]; allowCustom?: boolean; source: string }
    }
    interface Static {
      bot(): Schemastery<BotSelection>
      channel(): Schemastery<ChannelSelection>
      path(options?: { filters?: string[]; allowCreate?: boolean }): Schemastery<string>
      dynamic<T extends string | number | boolean = string>(
        name: string,
        options?: { refresh?: string; dependencies?: string[]; allowCustom?: boolean },
      ): Schemastery<T>
      computed<X>(
        inner: X,
      ): Schemastery<
        Schemastery.TypeS<X> | SwitchValue<Schemastery.TypeS<X>>,
        Schemastery.TypeT<X> | SwitchValue<Schemastery.TypeT<X>>
      >
    }
  }
  interface Schemastery<
    S = any,
    T = S,
    Mode extends 'plain' | 'defined' | 'volatile' | 'volatile-defined' = 'plain',
  > {
    title(label: string): Schemastery<S, T, Mode>
    visibleWhen(key: string): Schemastery<S, T, Mode>
    requiredUnless(...keys: string[]): Schemastery<S, T, Mode>
  }
  const Schema: SchemaFactory

  const h: ElementFactory
}
