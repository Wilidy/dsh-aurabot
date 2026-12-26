import React, { useCallback, useRef, useState } from './react.ts'

interface PageEdit {
  label: string
  save(): Promise<boolean | void>
  discard(): void
}
type EditRef = { current: PageEdit }

export const PageEdits = React.createContext(null)

export function usePageEdit(dirty: boolean, edit: PageEdit) {
  const context = React.useContext(PageEdits)
  const ref = useRef(edit)
  const register = context?.register
  const layoutEffect = React.useLayoutEffect || React.useEffect
  layoutEffect(() => { ref.current = edit }, [edit])
  layoutEffect(() => {
    if (dirty && register) return register(ref)
  }, [dirty, register])
  return context
}

export function usePageEdits() {
  const entries = useRef(new Set<EditRef>()).current as Set<EditRef>
  const [count, setCount] = useState(0)
  const register = useCallback((ref: EditRef) => {
    entries.add(ref)
    setCount(entries.size)
    return () => {
      entries.delete(ref)
      setCount(entries.size)
    }
  }, [entries])
  return {
    register,
    dirty: count > 0,
    labels: () => [...new Set([...entries].map(ref => ref.current.label))],
    discard: () => { for (const ref of [...entries]) ref.current.discard() },
    async save() {
      for (const ref of [...entries]) {
        if (entries.has(ref) && !(await ref.current.save())) return false
      }
      return true
    },
  }
}
