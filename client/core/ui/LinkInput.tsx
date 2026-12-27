import React from './react.ts'
import { webUrl } from './web-url.ts'

export function LinkInput({ value, label, children }) {
  const href = typeof value === 'string' && /^https?:\/\//i.test(value.trim()) ? webUrl(value) : ''
  return (
    <div className="ab-link-field">
      {children}
      {href && (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          data-hint="在新标签页打开链接"
          aria-label={'在新标签页打开' + (label || '链接')}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M14 4h6v6m0-6L10 14M10 6H5a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5" />
          </svg>
        </a>
      )}
    </div>
  )
}
