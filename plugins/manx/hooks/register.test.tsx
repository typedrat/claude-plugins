import { expect, test, type TestBody } from 'claude-code/testing'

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
    return { result: BASH_RESULT }
  })
}

test('a pipeline ending in a filter runs through tee and the model is told where the log is', async ($, on) => {
  const commands: string[] = []
  engine(on, commands)

  const result = await $.tool.call({ tool: 'Bash', command: 'make | tail -3', tool_use_id: 'u1' })

  expect(commands).toEqual([`make | tee '${LOG}' | tail -3`])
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
  expect(commands).toEqual([`make | tee '${LOG}' | tail -3`])
})

test('without a scratchpad the log goes beside the transcript', async ($, on) => {
  const commands: string[] = []
  engine(on, commands, [], { transcriptPath: '/t/s.jsonl' })

  await $.tool.call({ tool: 'Bash', command: 'make | tail -3', tool_use_id: 'u1' })

  expect(commands).toEqual(["make | tee '/t/s/tool-results/manx-u1.log' | tail -3"])
})

test('with neither a scratchpad nor a transcript the command runs unchanged', async ($, on) => {
  const commands: string[] = []
  engine(on, commands, [], { transcriptPath: '' })

  await $.tool.call({ tool: 'Bash', command: 'make | tail -3', tool_use_id: 'u1' })

  expect(commands).toEqual(['make | tail -3'])
})

const LINES = Array.from({ length: 15 }, (_, i) => `line ${i + 1}`).join('\n') + '\n'

function toolRow(isRunning: boolean, command = `make | tee '${LOG}' | tail -3`) {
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

function logOnDisk(on: On): void {
  on('session.info', () => ({
    value: { transcriptPath: '/t/s.jsonl', scratchpadDir: '/scratch' },
  }))
  on('fs.stat', () => ({
    value: { kind: 'file', size: LINES.length, mtimeMs: 0, isLink: false },
  }))
  on('fs.read', () => ({ value: LINES }))
}

test('a running call shows the last ten lines of its log', async ($, on) => {
  logOnDisk(on)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...toolRow(true), surface })

    const tail = await ui.find({ type: 'Text', text: /line 15/ })
    expect(tail?.text).toContain('line 6')
    expect(tail?.text).not.toContain('line 5\n')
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

  const ui = await $.ui.mount({ ...toolRow(true, 'make | tail -3'), surface: 'terminal' })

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

  expect((await ui.find({ type: 'Text', text: /line 15/ }))?.text).toContain('line 6')
  await ui.unmount()
})

test('the system prompt tells Claude to tee filtered pipelines into the scratchpad', async ($, on) => {
  on('session.info', () => ({ value: { transcriptPath: '/t/s.jsonl', scratchpadDir: '/scratch' } }))
  on('prompt.compose', () => ({ sections: [{ id: 'core', text: 'core', scope: 'shared' }] }))

  const { sections } = await $.prompt.compose({
    model: 'claude-opus-5-5',
    promptModel: 'claude-opus-5-5',
    surfaces: ['terminal'],
    tools: ['Bash'],
    outputStyle: null,
    traits: [],
  })

  const manx = sections.find(section => section.id === 'manx')
  expect(manx?.scope).toBe('session')
  expect(manx?.text).toContain('tee /scratch/manx-')
})
