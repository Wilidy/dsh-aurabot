export const TOKEN_RE = /(?:[^\s"'`]+|"(?:[^"\\]|\\.)*"|'[^']*'|`(?:[^`\\]|\\.)*`)/g

export function unquote(s) {
  const t = String(s == null ? '' : s)
  if (t.length >= 2) {
    const a = t[0]
    if ((a === '"' || a === "'" || a === '`') && t[t.length - 1] === a) {
      const body = t.slice(1, -1)

      return a === '"' ? body.replace(/\\"/g, '"') : body
    }
  }
  return t
}

export function baseName(s) {
  return unquote(s)
    .replace(/^.*[\\/]/, '')
    .toLowerCase()
}

export function splitSegments(text) {
  const out = []
  let cur = ''
  let quote = ''
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      cur += ch
      if (ch === '\\' && quote === '"') {
        if (i + 1 < text.length) cur += text[++i]
        continue
      }
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      cur += ch
      continue
    }
    if ('\n;|&()'.includes(ch)) {
      out.push(cur)
      cur = ''
      continue
    }
    cur += ch
  }
  out.push(cur)
  return out
}

const PREFIX_WORDS = new Set([
  'sudo',
  'doas',
  'env',
  'nohup',
  'command',
  'builtin',
  'exec',
  'time',
  'timeout',
  'nice',
  'ionice',
  'stdbuf',
  'chrt',
  'then',
  'do',
  'else',
  'elif',
  'if',
  'while',
  'until',
  '!',
  '{',
])
const PREFIX_ARG_FLAGS = {
  sudo: new Set(['-u', '-g', '-p', '-c', '-C', '-h', '-r', '-t', '-U', '-T', '-D', '-R']),
  doas: new Set(['-u', '-C']),
  env: new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string']),
  nice: new Set(['-n', '--adjustment']),
  ionice: new Set(['-c', '-n', '-p', '-u', '--class', '--classdata']),
  stdbuf: new Set(['-i', '-o', '-e']),
  chrt: new Set(['-p', '-P', '-T', '-D']),
  timeout: new Set(['-s', '-k', '--signal', '--kill-after']),
  time: new Set(['-f', '-o', '--format', '--output']),
}

export function commandIndex(tokens) {
  let i = 0
  while (i < tokens.length) {
    const raw = tokens[i]
    const base = baseName(raw)
    if (raw.startsWith('-')) {
      i++
      continue
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(unquote(raw))) {
      i++
      continue
    }
    if (base === 'command') {
      let j = i + 1
      let lookup = false
      while (j < tokens.length && tokens[j].startsWith('-')) {
        if (tokens[j] === '-v' || tokens[j] === '-V') lookup = true
        j++
      }
      if (lookup) return -1
      i = j
      continue
    }
    if (PREFIX_WORDS.has(base)) {
      i++
      const argFlags = PREFIX_ARG_FLAGS[base]
      while (i < tokens.length) {
        const n = tokens[i]
        if (n.startsWith('-')) {
          if (argFlags && argFlags.has(n) && i + 1 < tokens.length) i += 2
          else i++
          continue
        }
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(unquote(n))) {
          i++
          continue
        }
        break
      }
      continue
    }
    return i
  }
  return -1
}
