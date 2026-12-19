/**
 * Turns a line of terminal output into text segments with the styles its SGR
 * escape sequences set, since drawn text may hold no escape sequences itself.
 * Every other escape sequence and control character is dropped.
 */

export type Style = {
  color?: string
  backgroundColor?: string
  bold?: boolean
  dimColor?: boolean
  italic?: boolean
  underline?: boolean
  inverse?: boolean
  strikethrough?: boolean
}

export type Segment = { text: string; style: Style }

// The eight basic colours keep their names so they follow the person's
// terminal palette; anything brighter or finer is given as hex.
const BASIC = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']
const BRIGHT = [
  '#7f7f7f',
  '#ff0000',
  '#00ff00',
  '#ffff00',
  '#5c5cff',
  '#ff00ff',
  '#00ffff',
  '#ffffff',
]

function hex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map(value => Math.max(0, Math.min(255, value)).toString(16).padStart(2, '0')).join('')}`
}

/** A colour of the 256-colour palette. */
function paletteColor(index: number): string | undefined {
  if (!Number.isInteger(index) || index < 0 || index > 255) return undefined
  if (index < 8) return BASIC[index]
  if (index < 16) return BRIGHT[index - 8]
  if (index < 232) {
    const levels = [0, 95, 135, 175, 215, 255]
    const offset = index - 16
    return hex(
      levels[Math.floor(offset / 36)] ?? 0,
      levels[Math.floor(offset / 6) % 6] ?? 0,
      levels[offset % 6] ?? 0,
    )
  }
  const level = 8 + (index - 232) * 10
  return hex(level, level, level)
}

/** Applies one SGR sequence's parameters to a style. */
function applySgr(style: Style, parameters: string): Style {
  const codes = parameters === '' ? [0] : parameters.split(/[;:]/).map(code => Number(code || 0))
  let next = { ...style }
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i] ?? 0
    if (code === 0) next = {}
    else if (code === 1) next.bold = true
    else if (code === 2) next.dimColor = true
    else if (code === 3) next.italic = true
    else if (code === 4) next.underline = true
    else if (code === 7) next.inverse = true
    else if (code === 9) next.strikethrough = true
    else if (code === 22) {
      delete next.bold
      delete next.dimColor
    } else if (code === 23) delete next.italic
    else if (code === 24) delete next.underline
    else if (code === 27) delete next.inverse
    else if (code === 29) delete next.strikethrough
    else if (code >= 30 && code <= 37) next.color = BASIC[code - 30]
    else if (code === 39) delete next.color
    else if (code >= 40 && code <= 47) next.backgroundColor = BASIC[code - 40]
    else if (code === 49) delete next.backgroundColor
    else if (code >= 90 && code <= 97) next.color = BRIGHT[code - 90]
    else if (code >= 100 && code <= 107) next.backgroundColor = BRIGHT[code - 100]
    else if (code === 38 || code === 48) {
      const key = code === 38 ? 'color' : 'backgroundColor'
      let value: string | undefined
      if (codes[i + 1] === 5) {
        value = paletteColor(codes[i + 2] ?? -1)
        i += 2
      } else if (codes[i + 1] === 2) {
        value = hex(codes[i + 2] ?? 0, codes[i + 3] ?? 0, codes[i + 4] ?? 0)
        i += 4
      }
      if (value !== undefined) next[key] = value
    }
  }
  return next
}

// An escape sequence: CSI (whose final `m` is SGR), OSC up to BEL or ST, or
// any other form, intermediate bytes then one final byte (`ESC 7`, `ESC ( B`).
const ESCAPE = /\x1b(?:\[([0-?]*)([ -/]*)([@-~])|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[ -/]*[0-~]?)/y
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f]/g

export function styledSegments(line: string): Segment[] {
  let segments: Segment[] = []
  let style: Style = {}

  const add = (text: string): void => {
    const visible = text.replace(CONTROL, '')
    if (visible === '') return
    const last = segments.at(-1)
    if (last !== undefined && JSON.stringify(last.style) === JSON.stringify(style)) {
      last.text += visible
    } else {
      segments.push({ text: visible, style: { ...style } })
    }
  }

  let start = 0
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (c === '\r') {
      // A carriage return redraws the line, as a progress bar does; what it
      // overwrote is not shown, and the style in force carries on.
      segments = []
      start = i + 1
    } else if (c === '\x1b') {
      add(line.slice(start, i))
      ESCAPE.lastIndex = i
      const match = ESCAPE.exec(line)
      const length = match?.[0].length ?? 1
      if (match?.[3] === 'm' && match[2] === '') style = applySgr(style, match[1] ?? '')
      i += length - 1
      start = i + 1
    }
  }
  add(line.slice(start))
  return segments
}
