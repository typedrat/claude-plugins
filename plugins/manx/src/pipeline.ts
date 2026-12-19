/**
 * Finds pipelines whose last stage is an output filter and puts a `tee` stage
 * in front of that filter, so the unfiltered stream is also written to a log.
 *
 * Commands are read with a full Bash parser. A command that does not parse
 * cleanly is left untouched, because a wrong rewrite changes what runs.
 */

import { parse } from 'unbash'
import type { CommandNode, CompoundList, PipelineNode, Statement, Word } from 'unbash'

const FILTERS = new Set(['tail', 'head', 'grep', 'egrep', 'fgrep', 'rg', 'sed'])

/** Quotes a value as one shell word using single quotes. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

// Appending, so several pipelines (or a loop) in one command all keep their
// output; the log is emptied before the command runs.
function teeStage(logPath: string): string {
  return `tee -a ${shellQuote(logPath)} | `
}

type Stage = Extract<CommandNode, { type: 'Command' }>

/** A word's value when it is fixed text: no expansion, glob or brace. */
function fixedValue(word: Word | undefined): string | undefined {
  if (word === undefined) return undefined
  const isFixed = (word.parts ?? []).every(
    part =>
      part.type === 'Literal' ||
      part.type === 'SingleQuoted' ||
      (part.type === 'DoubleQuoted' && part.parts.every(child => child.type === 'Literal')),
  )
  return isFixed ? word.value : undefined
}

function nameOf(stage: CommandNode | undefined): string | undefined {
  if (stage?.type !== 'Command') return undefined
  return fixedValue(stage.name)?.split('/').pop()
}

/** The filter's name when the stage is a recognized trailing filter. */
function filterOf(stage: CommandNode | undefined): string | undefined {
  const name = nameOf(stage)
  if (name === undefined || !FILTERS.has(name)) return undefined
  if (name === 'sed') {
    const words = (stage as Stage).args.map(arg => (arg.type === 'Word' ? fixedValue(arg) : undefined))
    const isQuiet = words.some(
      word => word !== undefined && (/^-[A-Za-z]*n/.test(word) || word === '--quiet' || word === '--silent'),
    )
    if (!isQuiet) return undefined
  }
  return name
}

type FilteredPipeline = {
  /** The pipeline's stages, the filter last. */
  stages: readonly CommandNode[]
  filter: string
}

/**
 * Every pipeline ending in a recognized filter whose output reaches the
 * command's own output: in the top-level list and in the bodies of compound
 * commands, but not inside substitutions, function definitions, background
 * jobs, or as a stage of a larger pipeline.
 */
function filteredPipelines(command: string): FilteredPipeline[] | undefined {
  const script = parse(command)
  // `source` is set where positions index a decoded copy of the command.
  if ((script.errors?.length ?? 0) > 0 || script.source !== undefined) return undefined

  const found: FilteredPipeline[] = []
  const visitList = (statements: readonly Statement[]): void => {
    for (const statement of statements) {
      if (!statement.background) visit(statement.command)
    }
  }
  const visitBody = (list: CompoundList | undefined): void => {
    if (list !== undefined) visitList(list.commands)
  }
  const visit = (node: PipelineNode | Statement['command']): void => {
    switch (node.type) {
      case 'Pipeline': {
        const filter = filterOf(node.commands.at(-1))
        if (filter !== undefined && node.commands.length >= 2) {
          found.push({ stages: node.commands, filter })
        }
        break
      }
      case 'AndOr':
        for (const part of node.commands) visit(part)
        break
      case 'Redirected':
        visit(node.command)
        break
      case 'If':
        visitBody(node.clause)
        visitBody(node.then)
        for (const elif of node.elif) {
          visitBody(elif.clause)
          visitBody(elif.then)
        }
        visitBody(node.else)
        break
      case 'While':
        visitBody(node.clause)
        visitBody(node.body)
        break
      case 'For':
      case 'Select':
      case 'ArithmeticFor':
      case 'Subshell':
      case 'BraceGroup':
        visitBody(node.body)
        break
      case 'Case':
        for (const item of node.items) visitBody(item.body)
        break
    }
  }
  visitList(script.commands)
  return found
}

/**
 * Inserts a `tee` of the log before every trailing filter that has no `tee`
 * in front of it already. Answers the rewritten command and the first
 * filter's name, or undefined when nothing qualifies.
 */
export function insertTee(
  command: string,
  logPath: string,
): { command: string; filter: string } | undefined {
  // An added stage shifts every pipeline status the command reads afterwards.
  if (/\b(PIPESTATUS|pipestatus)\b/.test(command)) return undefined
  const insertions = (filteredPipelines(command) ?? []).filter(
    ({ stages }) => nameOf(stages.at(-2)) !== 'tee',
  )
  const [first] = insertions
  if (first === undefined) return undefined

  let rewritten = command
  const positions = insertions.map(({ stages }) => stages.at(-1)?.pos ?? 0).sort((a, b) => b - a)
  for (const at of positions) {
    rewritten = rewritten.slice(0, at) + teeStage(logPath) + rewritten.slice(at)
  }
  return { command: rewritten, filter: first.filter }
}

/** The one fixed file a `tee` stage writes, with no option but `-a`. */
function teeTarget(stage: CommandNode | undefined): string | undefined {
  if (nameOf(stage) !== 'tee') return undefined
  const { args, redirects } = stage as Stage
  if (redirects.length > 0) return undefined
  const words = args.map(arg => (arg.type === 'Word' ? fixedValue(arg) : undefined))
  const [first, second] = words
  if (words.length === 1) return first
  return words.length === 2 && first === '-a' ? second : undefined
}

/**
 * The manx log a pipeline already writes: a `tee` to `<logDir>/manx-*.log`
 * directly before a trailing filter, after at least one other stage.
 */
export function findTeeLog(
  command: string,
  logDir: string,
): { log: string; filter: string } | undefined {
  for (const { stages, filter } of filteredPipelines(command) ?? []) {
    if (stages.length < 3) continue
    const log = teeTarget(stages.at(-2))
    if (log === undefined || !log.startsWith(`${logDir}/`)) continue
    if (/^manx-[^/]+\.log$/.test(log.slice(logDir.length + 1))) return { log, filter }
  }
  return undefined
}

/** Removes every `tee` stage `insertTee` added for this log. */
export function removeTee(command: string, logPath: string): string {
  return command.replaceAll(teeStage(logPath), '')
}
