/**
 * Finds pipelines whose last stage is an output filter and puts a `tee` stage
 * in front of that filter, so the unfiltered stream is also written to a log.
 *
 * The scanner is deliberately conservative: anything it cannot classify with
 * certainty (heredocs, backticks, `$'…'` strings, comments, unbalanced quotes
 * or brackets) leaves the command untouched, because a wrong rewrite changes
 * what runs.
 */

const FILTERS = new Set(['tail', 'head', 'grep', 'egrep', 'fgrep', 'rg', 'sed'])
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

/** Quotes a value as one shell word using single quotes. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

// Appending, so several pipelines (or a loop) in one command all keep their
// output; the log is emptied before the command runs.
function teeStage(logPath: string): string {
  return `tee -a ${shellQuote(logPath)} | `
}

type Pipeline = { stageStarts: number[]; end: number }

/**
 * Splits a command into its top-level pipelines; undefined when unsure.
 *
 * Nesting is tracked as a stack, because quotes inside `$(…)` or `${…}` that
 * sit within double quotes start afresh: `"$(echo "a | tail")"` holds no
 * top-level pipe.
 */
function scanPipelines(command: string): Pipeline[] | undefined {
  if (command.includes('<<') || command.includes('`') || command.includes("$'")) return undefined

  const pipelines: Pipeline[] = []
  let stageStarts = [0]
  const stack: Array<'(' | '{' | '"'> = []

  const finish = (end: number, next: number): void => {
    pipelines.push({ stageStarts, end })
    stageStarts = [next]
  }

  for (let i = 0; i < command.length; i++) {
    const c = command[i]
    const next = command[i + 1]

    if (stack.at(-1) === '"') {
      if (c === '\\') i++
      else if (c === '"') stack.pop()
      else if (c === '$' && (next === '(' || next === '{')) {
        stack.push(next)
        i++
      }
      continue
    }

    if (c === '\\') {
      i++
      continue
    }
    if (c === "'") {
      const close = command.indexOf("'", i + 1)
      if (close === -1) return undefined
      i = close
      continue
    }
    if (c === '"' || c === '(' || c === '{') {
      stack.push(c)
      continue
    }
    if (c === ')' || c === '}') {
      if (stack.pop() !== (c === ')' ? '(' : '{')) return undefined
      continue
    }
    // A `#` that starts a word opens a comment, which could hide anything.
    if (c === '#' && (i === 0 || /\s/.test(command[i - 1] ?? ''))) return undefined
    if (stack.length > 0) continue

    if (c === '|') {
      // `>|` is a redirection that overrides noclobber, not a pipe.
      if (command[i - 1] === '>') continue
      if (next === '|') {
        finish(i, i + 2)
        i++
      } else if (next === '&') {
        stageStarts.push(i + 2)
        i++
      } else {
        stageStarts.push(i + 1)
      }
    } else if (c === '&') {
      // zsh's `&|` and `&!` background and disown a job.
      if (next === '|' || next === '!') return undefined
      const isRedirection = command[i - 1] === '>' || command[i - 1] === '<' || next === '>'
      if (isRedirection) continue
      const width = next === '&' ? 2 : 1
      finish(i, i + width)
      i += width - 1
    } else if (c === ';' || c === '\n') {
      finish(i, i + 1)
    }
  }

  if (stack.length !== 0) return undefined
  finish(command.length, command.length)
  return pipelines
}

/** The filter's name when the stage text is a recognized trailing filter. */
function filterOf(stage: string): string | undefined {
  const words = stage.trim().split(/\s+/)
  let index = 0
  while (ASSIGNMENT.test(words[index] ?? '')) index++

  const name = words[index]?.split('/').pop()
  if (name === undefined || !FILTERS.has(name)) return undefined
  if (name === 'sed' && !words.slice(index + 1).some(word => /^-[A-Za-z]*n/.test(word))) {
    return undefined
  }
  return name
}

type TrailingFilter = {
  /** Offset of the filter stage's first word. */
  at: number
  filter: string
  /** The stage before the filter, and whether a stage precedes that one. */
  previous: string
  isPreviousFirst: boolean
}

/** Every top-level pipeline that ends in a recognized filter. */
function trailingFilters(command: string): TrailingFilter[] | undefined {
  const pipelines = scanPipelines(command)
  if (pipelines === undefined) return undefined

  const found: TrailingFilter[] = []
  for (const { stageStarts, end } of pipelines) {
    const start = stageStarts.at(-1)
    const previousStart = stageStarts.at(-2)
    if (start === undefined || previousStart === undefined) continue
    const filter = filterOf(command.slice(start, end))
    if (filter === undefined) continue
    found.push({
      at: start + command.slice(start, end).search(/\S/),
      filter,
      // The previous stage runs up to its `|` or `|&`.
      previous: command.slice(previousStart, start).replace(/\|&?$/, ''),
      isPreviousFirst: stageStarts.length === 2,
    })
  }
  return found
}

/** The file a `tee` stage writes when it names exactly one, with no option but `-a`. */
function teeTarget(stage: string): string | undefined {
  const match = /^tee\s+(?:-a\s+)?(?:'([^']*)'|"([^"$`\\]*)"|([^\s'"$`\\;|&<>]+))$/.exec(stage.trim())
  return match === null ? undefined : (match[1] ?? match[2] ?? match[3])
}

/**
 * Inserts a `tee` of the log before every top-level pipeline's trailing
 * filter that has no `tee` in front of it already. Answers the rewritten
 * command and the first filter's name, or undefined when nothing qualifies.
 */
export function insertTee(
  command: string,
  logPath: string,
): { command: string; filter: string } | undefined {
  // An added stage shifts every pipeline status the command reads afterwards.
  if (/\b(PIPESTATUS|pipestatus)\b/.test(command)) return undefined
  const insertions = (trailingFilters(command) ?? []).filter(
    ({ previous }) => !/^tee(\s|$)/.test(previous.trim()),
  )
  const [first] = insertions
  if (first === undefined) return undefined

  let rewritten = command
  for (const { at } of [...insertions].reverse()) {
    rewritten = rewritten.slice(0, at) + teeStage(logPath) + rewritten.slice(at)
  }
  return { command: rewritten, filter: first.filter }
}

/**
 * The manx log a pipeline already writes: a `tee` to `<logDir>/manx-*.log`
 * directly before a trailing filter, after at least one other stage.
 */
export function findTeeLog(
  command: string,
  logDir: string,
): { log: string; filter: string } | undefined {
  for (const { filter, previous, isPreviousFirst } of trailingFilters(command) ?? []) {
    if (isPreviousFirst) continue
    const log = teeTarget(previous)
    if (log === undefined || !log.startsWith(`${logDir}/`)) continue
    if (/^manx-[^/]+\.log$/.test(log.slice(logDir.length + 1))) return { log, filter }
  }
  return undefined
}

/** Removes every `tee` stage `insertTee` added for this log. */
export function removeTee(command: string, logPath: string): string {
  return command.replaceAll(teeStage(logPath), '')
}
