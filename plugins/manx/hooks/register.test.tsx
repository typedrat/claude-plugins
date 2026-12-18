import { expect, test } from 'claude-code/testing'

const LOG = '/scratch/manx-u1.log'
const BASH_RESULT = { stdout: 'x', stderr: '', interrupted: false, isImage: false }

type On = Parameters<Parameters<typeof test>[1]>[1]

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
