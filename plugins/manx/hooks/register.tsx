import type { EngineInterface, Register, Timer } from 'claude-code'
import type { LogTail } from '../types'
import { styledSegments } from './ansi'
import { findTeeLog, insertTee, removeTee } from './pipeline'

/**
 * Where logs go. The scratchpad comes first because sandboxed commands may
 * write there; a `tee` that cannot open its file prints an error, which would
 * change the command's output.
 */
async function logDirectoryOf($: EngineInterface): Promise<string | undefined> {
  const { scratchpadDir, transcriptPath } = await $.session.info()
  if (scratchpadDir) return scratchpadDir
  if (transcriptPath) return `${transcriptPath.replace(/\.jsonl$/, '')}/tool-results`
  return undefined
}

async function logPathFor($: EngineInterface, toolUseId: string): Promise<string | undefined> {
  const directory = await logDirectoryOf($)
  return directory === undefined ? undefined : `${directory}/manx-${toolUseId}.log`
}

function instructions(directory: string): string {
  return [
    'When a command is a pipeline ending in `tail`, `head`, `grep`, `egrep`, `fgrep`, ' +
      '`rg` or `sed -n`, put a `tee` stage directly in front of that filter, writing to ' +
      `\`${directory}/manx-<name>.log\` with a short <name> not used before in this ` +
      'session. For example:',
    '',
    `    cargo test 2>&1 | tee ${directory}/manx-cargo-test.log | tail -30`,
    '',
    'Where one command holds several such pipelines or runs one in a loop, give each ' +
      'the same log with `tee -a`. The person watches the log while the command runs, ' +
      'and the result names it so you can read the lines the filter left out. Leave it ' +
      'out of commands run in the background.',
  ].join('\n')
}

const LIVE_LINES = 10
const REFRESH_MS = 500
// Enough to hold the last lines of any reasonable output without reading
// the whole log on every redraw.
const TAIL_BYTES = 64 * 1024

// A foreground Bash call ends or moves to the background within ten minutes;
// a log watched longer belongs to a row that will not be drawn again.
const WATCH_LIMIT_MS = 11 * 60 * 1000

/** The last lines of a log, or none when it cannot be read. */
async function lastLines($: EngineInterface, log: string): Promise<LogTail> {
  try {
    const { size } = await $.fs.stat(log)
    const offset = Math.max(0, size - TAIL_BYTES)
    const text = await $.fs.read(log, { offset, length: size - offset })
    const lines = text.split('\n')
    if (lines.at(-1) === '') lines.pop()
    return lines.slice(-LIVE_LINES)
  } catch {
    return []
  }
}

const TAIL = { plugin: 'manx', key: 'tail' } as const

/**
 * Logs of running calls, by path, with when watching began and the lines last
 * published. One timer polls them all and publishes changes through state,
 * so only the rows that read a changed log are drawn again.
 */
const watched = new Map<string, { since: number; text?: string }>()
let poller: Timer | undefined

async function poll($: EngineInterface): Promise<void> {
  const now = await $.clock.now()
  for (const [log, entry] of watched) {
    if (now - entry.since > WATCH_LIMIT_MS) {
      watched.delete(log)
      continue
    }
    const lines = await lastLines($, log)
    const text = lines.join('\n')
    if (text === entry.text) continue
    entry.text = text
    await $.state.set({ ...TAIL, id: log }, lines)
  }
  if (watched.size === 0) {
    poller?.cancel()
    poller = undefined
  }
}

async function watch($: EngineInterface, log: string): Promise<void> {
  if (!watched.has(log)) watched.set(log, { since: await $.clock.now() })
  poller ??= $.clock.every(REFRESH_MS, () => void poll($))
}

/** The log a Bash call writes, whether Claude wrote the tee or manx inserts it. */
function logOfCall(
  directory: string,
  toolUseId: string,
  input: { command: string; run_in_background?: unknown },
): string | undefined {
  const written = findTeeLog(input.command, directory)
  if (written !== undefined) return written.log
  if (input.run_in_background) return undefined
  const log = `${directory}/manx-${toolUseId}.log`
  return insertTee(input.command, log) === undefined ? undefined : log
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`
  const units = ['KiB', 'MiB', 'GiB', 'TiB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value.toFixed(1)} ${units[unit]}`
}

export const register: Register = on => {
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    if (e.run_in_background || !e.tool_use_id) return next(e)
    const directory = await logDirectoryOf($)
    if (directory === undefined) return next(e)

    // A tee Claude wrote is used as written; otherwise one is inserted.
    const written = findTeeLog(e.command, directory)
    const rewrite =
      written === undefined ? insertTee(e.command, `${directory}/manx-${e.tool_use_id}.log`) : undefined
    const log = written?.log ?? (rewrite && `${directory}/manx-${e.tool_use_id}.log`)
    const filter = written?.filter ?? rewrite?.filter
    if (log === undefined || filter === undefined) return next(e)

    // tee creates the file but not its folder.
    await $.fs.write(log, '')
    const ran = await next(rewrite === undefined ? e : { ...e, command: rewrite.command })
    if (ran.deny !== undefined) return ran

    // A filter that matches nothing exits non-zero, and a failing command's
    // output matters most; only a call that wrote nothing gets no note.
    const size = await $.fs.stat(log).then(
      stat => stat.size,
      () => 0,
    )
    if (size === 0) return ran
    const note =
      `Full output (${formatSize(size)}) of this command saved to ${log}; ` +
      `read it for lines the ${filter} stage omitted.`
    return { ...ran, context: [...(ran.context ?? []), note] }
  }).catch(($, e, next) => next(e))

  on('tool.describe', { tool: 'Bash' }, async ($, e, next) => {
    const described = await next(e)
    const directory = await logDirectoryOf($)
    if (directory === undefined) return described
    // Without this a description added mid-session waits for a compaction.
    return {
      ...described,
      description: `${described.description}\n\n${instructions(directory)}`,
      breakPromptCache: true,
    }
  })

  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const { tool_use_id, tool, input, isRunning, isExpanded } = e.props
    const call = input as { command?: unknown; run_in_background?: unknown } | undefined
    if (tool !== 'Bash' || typeof call?.command !== 'string') return next(e)
    const directory = await logDirectoryOf($)
    if (directory === undefined) return next(e)
    // The row carries the input as Claude sent it, before any rewrite.
    const log = logOfCall(directory, tool_use_id, { ...call, command: call.command })
    if (log === undefined) return next(e)

    if (!isRunning) {
      watched.delete(log)
      if (isExpanded) return next(e)
      // A call refused before it ran leaves an empty log.
      const size = await $.fs.stat(log).then(
        stat => stat.size,
        () => 0,
      )
      if (size === 0) return next(e)
      const { Box, Text } = $.ui.resolve(e)
      return (
        <Box flexDirection="column">
          {await next(e)}
          <Text dimColor>{`Full output: ${log}`}</Text>
        </Box>
      )
    }

    await watch($, log)
    const { value } = await $.state.get({ ...TAIL, id: log })
    const lines = value ?? (await lastLines($, log))
    const { Box, Text } = $.ui.resolve(e)
    return (
      <Box flexDirection="column">
        {await next(e)}
        {lines.map(line => {
          const segments = styledSegments(line)
          // A space keeps a blank line's row; an empty Text may draw no row.
          if (segments.length === 0) return <Text> </Text>
          // Coloured output keeps its colour; plain output is dim beside the row.
          return (
            <Text>
              {segments.map(({ text, style }) =>
                Object.keys(style).length === 0 ? (
                  <Text dimColor>{text}</Text>
                ) : (
                  <Text {...style}>{text}</Text>
                ),
              )}
            </Text>
          )
        })}
      </Box>
    )
  })

  // Permissions judge the command the model wrote; the tee only copies its
  // output to a file this plugin chose. The question itself is pinned, so the
  // original is asked about as a separate query. Its allow or deny settles the
  // call; an ask goes through the normal flow (prompt, auto-mode classifier).
  on('tool.check', { tool: 'Bash' }, async ($, e, next) => {
    const input = e.input as { command?: unknown }
    if (!e.tool_use_id || typeof input.command !== 'string') return next(e)
    const log = await logPathFor($, e.tool_use_id)
    if (log === undefined) return next(e)
    const original = removeTee(input.command, log)
    if (original === input.command) return next(e)

    const { decision } = await $.tool.check({
      tool: 'Bash',
      input: { ...input, command: original },
    })
    return decision === 'ask' ? next(e) : { decision }
  })
}
