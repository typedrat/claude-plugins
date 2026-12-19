import type { ToolCallResult } from 'claude-code'
import { expect, mock, test, type TestBody } from 'claude-code/testing'

const LOG = '/scratch/manx-u1.log'
const BASH_RESULT = { stdout: 'x', stderr: '', interrupted: false, isImage: false }

type On = Parameters<TestBody>[1]

/** Stands in for the engine: a session with a scratchpad and a 2 KiB log. */
function engine(
  on: On,
  commands: string[],
  checked: string[] = [],
  info: { transcriptPath: string; scratchpadDir?: string } = {
    transcriptPath: '/t/s.jsonl',
    scratchpadDir: '/scratch',
  },
  answer: () => ToolCallResult = () => ({ result: BASH_RESULT }),
): void {
  on('session.info', () => ({ value: info }))
  on('fs.write', () => ({ value: undefined }))
  on('fs.stat', () => ({
    value: { kind: 'file', size: 2048, mtimeMs: 0, isLink: false },
  }))
  on('tool.check', (_, e) => {
    checked.push((e.input as { command: string }).command)
    return { decision: 'allow' }
  })
  on('tool.call', (_, e) => {
    commands.push((e as { command: string }).command)
    return answer()
  })
}

test('a pipeline ending in a filter runs through tee and the model is told where the log is', async ($, on) => {
  const commands: string[] = []
  engine(on, commands)

  const result = await $.tool.call({ tool: 'Bash', command: 'make | tail -3', tool_use_id: 'u1' })

  expect(commands).toEqual([`make | tee -a '${LOG}' | tail -3`])
  expect(result.context).toContain(
    `Full output (2.0 KiB) of this command saved to ${LOG}; read it for lines the tail stage omitted.`,
  )
})

test('a command without a trailing filter runs unchanged and adds no note', async ($, on) => {
  const commands: string[] = []
  engine(on, commands)

  const result = await $.tool.call({ tool: 'Bash', command: 'ls', tool_use_id: 'u1' })

  expect(commands).toEqual(['ls'])
  expect(result.context ?? []).toEqual([])
})

test('a background command runs unchanged', async ($, on) => {
  const commands: string[] = []
  engine(on, commands)

  await $.tool.call({
    tool: 'Bash',
    command: 'make | tail -3',
    run_in_background: true,
    tool_use_id: 'u1',
  })

  expect(commands).toEqual(['make | tail -3'])
})

test('the permission check judges the command as the model wrote it', async ($, on) => {
  const commands: string[] = []
  const checked: string[] = []
  engine(on, commands, checked)

  await $.tool.call({ tool: 'Bash', command: 'make | tail -3', tool_use_id: 'u1' })

  expect(checked).toEqual(['make | tail -3'])
  expect(commands).toEqual([`make | tee -a '${LOG}' | tail -3`])
})

test('without a scratchpad the log goes beside the transcript', async ($, on) => {
  const commands: string[] = []
  engine(on, commands, [], { transcriptPath: '/t/s.jsonl' })

  await $.tool.call({ tool: 'Bash', command: 'make | tail -3', tool_use_id: 'u1' })

  expect(commands).toEqual(["make | tee -a '/t/s/tool-results/manx-u1.log' | tail -3"])
})

test('with neither a scratchpad nor a transcript the command runs unchanged', async ($, on) => {
  const commands: string[] = []
  engine(on, commands, [], { transcriptPath: '' })

  await $.tool.call({ tool: 'Bash', command: 'make | tail -3', tool_use_id: 'u1' })

  expect(commands).toEqual(['make | tail -3'])
})

const LINES = Array.from({ length: 15 }, (_, i) => `line ${i + 1}`).join('\n') + '\n'

function toolRow(isRunning: boolean, command = `make | tee -a '${LOG}' | tail -3`) {
  return {
    plugin: 'manx',
    component: 'ToolUse',
    requestId: 'u1',
    props: {
      tool_use_id: 'u1',
      tool: 'Bash',
      input: { command },
      isRunning,
      isErrored: false,
      isInterrupted: false,
    },
  } as const
}

async function shownTexts(ui: { findAll: (query: { type: 'Text' }) => Promise<Array<{ text: string }>> }) {
  return (await ui.findAll({ type: 'Text' })).map(found => found.text)
}

function logOnDisk(on: On, read: () => string = () => LINES) {
  const clock = mock.clock(on)
  on('session.info', () => ({
    value: { transcriptPath: '/t/s.jsonl', scratchpadDir: '/scratch' },
  }))
  on('fs.stat', () => ({
    value: { kind: 'file', size: LINES.length, mtimeMs: 0, isLink: false },
  }))
  on('fs.read', () => ({ value: read() }))
  return clock
}

test('a running call shows the last ten lines of its log', async ($, on) => {
  logOnDisk(on)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...toolRow(true), surface })

    const shown = await shownTexts(ui)
    expect(shown).toContain('line 15')
    expect(shown).toContain('line 6')
    expect(shown).not.toContain('line 5')
    await ui.unmount()
  }
})

test('a finished call shows where its log is', async ($, on) => {
  logOnDisk(on)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...toolRow(false), surface })

    expect((await ui.find({ type: 'Text', text: /manx-u1\.log/ }))?.text).toBe(
      `Full output: ${LOG}`,
    )
    await ui.unmount()
  }
})

test('a call manx did not rewrite is drawn as the engine draws it', async ($, on) => {
  logOnDisk(on)

  const ui = await $.ui.mount({ ...toolRow(true, 'make | wc -l'), surface: 'terminal' })

  expect(await ui.find({ type: 'Text', text: /line 15/ })).toBe(undefined)
  await ui.unmount()
})

test('a tee Claude wrote itself is kept as written and gets the note', async ($, on) => {
  const commands: string[] = []
  const checked: string[] = []
  engine(on, commands, checked)
  const command = 'make | tee /scratch/manx-build.log | tail -3'

  const result = await $.tool.call({ tool: 'Bash', command, tool_use_id: 'u1' })

  expect(commands).toEqual([command])
  expect(checked).toEqual([command])
  expect(result.context).toContain(
    'Full output (2.0 KiB) of this command saved to /scratch/manx-build.log; read it for lines the tail stage omitted.',
  )
})

test('a call that ended in an error gets no note', async ($, on) => {
  on('session.info', () => ({ value: { transcriptPath: '/t/s.jsonl', scratchpadDir: '/scratch' } }))
  on('fs.write', () => ({ value: undefined }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 0, mtimeMs: 0, isLink: false } }))
  on('tool.check', () => ({ decision: 'allow' }))
  on('tool.call', () => ({ isError: true, result: 'refused', text: 'refused' }))

  const result = await $.tool.call({ tool: 'Bash', command: 'make | tail -3', tool_use_id: 'u1' })

  expect(result.context ?? []).toEqual([])
})

test('a running call with a tee Claude wrote shows its log', async ($, on) => {
  logOnDisk(on)

  const ui = await $.ui.mount({
    ...toolRow(true, 'make | tee /scratch/manx-build.log | tail -3'),
    surface: 'terminal',
  })

  expect(await shownTexts(ui)).toContain('line 6')
  await ui.unmount()
})

test('the Bash tool description tells Claude to tee filtered pipelines into the scratchpad', async ($, on) => {
  on('session.info', () => ({ value: { transcriptPath: '/t/s.jsonl', scratchpadDir: '/scratch' } }))
  on('tool.describe', (_, e) => ({ description: e.description }))

  const { description } = await $.tool.describe({
    tool: 'Bash',
    description: 'Executes a bash command.',
    provider: { plugin: 'engine', tier: 'core' },
  })

  expect(description.startsWith('Executes a bash command.')).toBe(true)
  expect(description).toContain('tee /scratch/manx-')
})

test('a call that failed but wrote output still gets the note', async ($, on) => {
  const commands: string[] = []
  engine(on, commands, [], undefined, () => ({ isError: true, result: 'exit 1', text: 'exit 1' }))

  const result = await $.tool.call({ tool: 'Bash', command: 'make | grep error', tool_use_id: 'u1' })

  expect(result.context?.some(line => line.includes(LOG))).toBe(true)
})

test('a call manx rewrote shows its log while it runs', async ($, on) => {
  logOnDisk(on)

  const ui = await $.ui.mount({ ...toolRow(true, 'make | tail -3'), surface: 'terminal' })

  expect(await shownTexts(ui)).toContain('line 6')
  await ui.unmount()
})

test('coloured output keeps its colour in the live view and plain text is drawn as is', async ($, on) => {
  logOnDisk(on, () => '\x1b[32mgreen line\x1b[0m\n\x1b]8;;https://x\x07link\x1b]8;;\x07\n')

  const ui = await $.ui.mount({ ...toolRow(true), surface: 'terminal' })

  const texts = await ui.findAll({ type: 'Text' })
  expect(texts.some(t => t.text === 'green line' && t.props.color === 'green')).toBe(true)
  expect(texts.some(t => t.text === 'link')).toBe(true)
  expect(texts.some(t => t.props.dimColor === true)).toBe(false)
  expect(texts.every(t => !t.text.includes('\x1b'))).toBe(true)
  await ui.unmount()
})

test('running rows share one refresh that reads each log once per tick', async ($, on) => {
  let reads = 0
  const clock = logOnDisk(on, () => (reads++, LINES))

  const first = await $.ui.mount({ ...toolRow(true), surface: 'terminal' })
  const second = await $.ui.mount({
    ...toolRow(true, 'make | tee /scratch/manx-other.log | tail -3'),
    requestId: 'u2',
    surface: 'terminal',
  })
  const before = reads
  for (let tick = 0; tick < 6; tick++) await clock.advance(500)

  expect(reads - before).toBeLessThanOrEqual(12)
  await first.unmount()
  await second.unmount()
})

test('a blank line in the log stays a row of the live view', async ($, on) => {
  logOnDisk(on, () => 'before\n\nafter\n')

  const ui = await $.ui.mount({ ...toolRow(true), surface: 'terminal' })

  const shown = await shownTexts(ui)
  expect(shown.slice(shown.indexOf('before'))).toEqual(['before', 'before', ' ', 'after', 'after'])
  await ui.unmount()
})
