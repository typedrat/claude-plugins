import type { EngineInterface, Register } from 'claude-code'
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

/** The last lines of a log, or none when it cannot be read. */
async function lastLines($: EngineInterface, log: string): Promise<string[]> {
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
    if (ran.deny !== undefined || ran.isError) return ran

    const size = await $.fs.stat(log).then(
      stat => stat.size,
      () => undefined,
    )
    if (size === undefined) return ran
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
    const { tool, input, isRunning, isExpanded } = e.props
    const command = (input as { command?: unknown } | undefined)?.command
    if (tool !== 'Bash' || typeof command !== 'string') return next(e)
    const directory = await logDirectoryOf($)
    const log = directory === undefined ? undefined : findTeeLog(command, directory)?.log
    if (log === undefined) return next(e)
    if (!isRunning && isExpanded) return next(e)

    const { Box, Text } = $.ui.resolve(e)
    const row = await next(e)
    if (!isRunning) {
      return (
        <Box flexDirection="column">
          {row}
          <Text dimColor>{`Full output: ${log}`}</Text>
        </Box>
      )
    }

    const lines = await lastLines($, log)
    $.clock.after(REFRESH_MS, () => $.ui.invalidate('ui.render'))
    return (
      <Box flexDirection="column">
        {row}
        {lines.length > 0 && <Text dimColor>{lines.join('\n')}</Text>}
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
