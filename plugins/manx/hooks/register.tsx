import type { Register } from 'claude-code'
import { insertTee, removeTee } from './pipeline'

type Engine = Parameters<Parameters<Parameters<Register>[0]>[1]>[0]

/**
 * Where a call's log goes. The scratchpad comes first because sandboxed
 * commands may write there; a `tee` that cannot open its file prints an
 * error, which would change the command's output.
 */
async function logPathFor($: Engine, toolUseId: string): Promise<string | undefined> {
  const { scratchpadDir, transcriptPath } = await $.session.info()
  const name = `manx-${toolUseId}.log`
  if (scratchpadDir) return `${scratchpadDir}/${name}`
  if (transcriptPath) return `${transcriptPath.replace(/\.jsonl$/, '')}/tool-results/${name}`
  return undefined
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
    const log = await logPathFor($, e.tool_use_id)
    if (log === undefined) return next(e)
    const rewrite = insertTee(e.command, log)
    if (rewrite === undefined) return next(e)

    // tee creates the file but not its folder.
    await $.fs.write(log, '')
    const ran = await next({ ...e, command: rewrite.command })
    if (ran.deny !== undefined) return ran

    const size = await $.fs.stat(log).then(
      stat => stat.size,
      () => undefined,
    )
    if (size === undefined) return ran
    const note =
      `Full output (${formatSize(size)}) of this command saved to ${log}; ` +
      `read it for lines the ${rewrite.filter} stage omitted.`
    return { ...ran, context: [...(ran.context ?? []), note] }
  }).catch(($, e, next) => next(e))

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
