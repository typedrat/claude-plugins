import { expect, test } from 'claude-code/testing'
import { insertTee, removeTee } from './pipeline'

const LOG = '/logs/manx-1.log'
const TEE = "tee '/logs/manx-1.log' | "

const REWRITTEN: ReadonlyArray<[string, string, string]> = [
  ['cargo test 2>&1 | tail -30', `cargo test 2>&1 | ${TEE}tail -30`, 'tail'],
  ['make |& grep error', `make |& ${TEE}grep error`, 'grep'],
  [
    'make && make test | tail -5; echo done',
    `make && make test | ${TEE}tail -5; echo done`,
    'tail',
  ],
  ['journalctl | sed -n 1,5p', `journalctl | ${TEE}sed -n 1,5p`, 'sed'],
  ['ls | FOO=1 tail -3', `ls | ${TEE}FOO=1 tail -3`, 'tail'],
  ['dmesg | rg usb', `dmesg | ${TEE}rg usb`, 'rg'],
  ['seq 100 | head -n 5', `seq 100 | ${TEE}head -n 5`, 'head'],
]

const UNCHANGED = [
  'tail -f log.txt',
  'grep x file',
  'echo "a | tail"',
  "echo 'a | tail'",
  'x=$(ls | tail -1)',
  'ls | tail -1 | wc -l',
  'cat <<EOF | tail\nx\nEOF',
  'ls | `echo tail`',
  'ls | sed s/a/b/',
  'echo "unterminated | tail',
  'ls || tail -1',
  'ls',
]

test('a trailing filter gets a tee stage in front of it', () => {
  for (const [command, rewritten, filter] of REWRITTEN) {
    expect(insertTee(command, LOG)).toEqual({ command: rewritten, filter })
  }
})

test('commands without a top-level trailing filter are left alone', () => {
  for (const command of UNCHANGED) {
    expect(insertTee(command, LOG)).toBe(undefined)
  }
})

test('a log path holding a single quote is quoted for the shell', () => {
  expect(insertTee('a | tail', "/it's.log")?.command).toBe(
    "a | tee '/it'\\''s.log' | tail",
  )
})

test('removing the tee stage restores the original command', () => {
  for (const [command] of REWRITTEN) {
    expect(removeTee(insertTee(command, LOG)!.command, LOG)).toBe(command)
  }
  expect(removeTee('ls', LOG)).toBe('ls')
})
