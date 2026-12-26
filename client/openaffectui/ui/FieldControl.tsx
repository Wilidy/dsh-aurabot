import * as React from 'react'

type Input = React.InputHTMLAttributes<HTMLInputElement> & { elementRef?: React.Ref<HTMLInputElement> }
type Area = React.TextareaHTMLAttributes<HTMLTextAreaElement> & { elementRef?: React.Ref<HTMLTextAreaElement> }

export function FieldControl({ elementRef, value, type, ...props }: Input) {
  const text = !type || ['text', 'password', 'email', 'url', 'tel'].includes(type)
  const empty = text && (value === null || value === '')
  return <input ref={elementRef} type={type} value={value === null ? '' : value}
    data-oa-field={text ? 'text' : type} data-empty={empty || undefined} {...props} />
}

export function AreaControl({ elementRef, value, ...props }: Area) {
  return <textarea ref={elementRef} value={value === null ? '' : value}
    data-oa-field="area" data-empty={value === null || value === '' || undefined} {...props} />
}
