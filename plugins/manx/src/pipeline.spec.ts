import { expect, test } from 'bun:test'
import { findTeeLog, insertTee, removeTee } from './pipeline'

const LOG = '/logs/manx-1.log'
const TEE = "tee -a '/logs/manx-1.log' | "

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
  ['cat <<EOF | tail\nx\nEOF', `cat <<EOF | ${TEE}tail\nx\nEOF`, 'tail'],
  [
    'for i in 1 2; do case $i in 1) echo a;; esac; done | tail -3',
    `for i in 1 2; do case $i in 1) echo a;; esac; done | ${TEE}tail -3`,
    'tail',
  ],
  ['if make; then make test | tail -5; fi', `if make; then make test | ${TEE}tail -5; fi`, 'tail'],
  [
    'while read l; do echo "$l" | grep x; done < f',
    `while read l; do echo "$l" | ${TEE}grep x; done < f`,
    'grep',
  ],
  ['{ make | tail -2; echo x; } | grep y', `{ make | tail -2; echo x; } | ${TEE}grep y`, 'grep'],
  ['case $x in a) make | tail -1;; esac', `case $x in a) make | ${TEE}tail -1;; esac`, 'tail'],
  ["echo 'it''s' | tail", `echo 'it''s' | ${TEE}tail`, 'tail'],
]

const UNCHANGED = [
  'tail -f log.txt',
  'grep x file',
  'echo "a | tail"',
  "echo 'a | tail'",
  'x=$(ls | tail -1)',
  'ls | tail -1 | wc -l',
  'ls | `echo tail`',
  'ls | sed s/a/b/',
  'echo "unterminated | tail',
  'ls || tail -1',
  'ls',
  'make | tail -1 &',
  'f() { make | tail; }',
  'echo $(make | tail -1)',
  'ls | $FILTER -1',
  'echo "$(echo "x | tail -1")"',
  'echo "${x:-a | tail}"',
  'seq 5 | tail -2; echo "${PIPESTATUS[@]}"',
  'seq 5 | tail -2; echo $pipestatus',
  'echo hi >| head',
  'make &| tail',
  'make &! tail',
  'make | tee build.log | tail -3',
  "make | tee '/logs/manx-1.log' | tail -3",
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
    "a | tee -a '/it'\\''s.log' | tail",
  )
})

test('removing the tee stage restores the original command', () => {
  for (const [command] of REWRITTEN) {
    expect(removeTee(insertTee(command, LOG)!.command, LOG)).toBe(command)
  }
  expect(removeTee('ls', LOG)).toBe('ls')
})

test('a tee to a manx log in the log directory before a filter is recognised', () => {
  expect(findTeeLog('make | tee /scratch/manx-build.log | tail -3', '/scratch')).toEqual({
    log: '/scratch/manx-build.log',
    filter: 'tail',
  })
  expect(findTeeLog('make | tee -a /scratch/manx-a.log | head', '/scratch')).toEqual({
    log: '/scratch/manx-a.log',
    filter: 'head',
  })
  expect(findTeeLog('make | tee "/scratch/manx-d.log" | tail', '/scratch')).toEqual({
    log: '/scratch/manx-d.log',
    filter: 'tail',
  })
  expect(findTeeLog('if a; then make | tee /scratch/manx-e.log | tail; fi', '/scratch')).toEqual({
    log: '/scratch/manx-e.log',
    filter: 'tail',
  })
  expect(findTeeLog("make 2>&1 | tee '/scratch/manx-b.log' | grep x", '/scratch')).toEqual({
    log: '/scratch/manx-b.log',
    filter: 'grep',
  })
})

test('other tees are not taken for a manx log', () => {
  for (const command of [
    'make | tee /elsewhere/manx-b.log | tail',
    'make | tee /scratch/build.log | tail',
    'make | tee /scratch/../etc/manx-b.log | tail',
    'make | tee -i /scratch/manx-b.log | tail',
    'make | tee /scratch/manx-b.log',
    'make | tee /scratch/manx-b.log | wc -l',
    'make | tee /scratch/manx-*.log | tail',
    'make | tee /scratch/manx-{a,b}.log | tail',
    'make | tee $DIR/manx-b.log | tail',
    'make | tee /scratch/manx-b.log /scratch/manx-c.log | tail',
    'tee /scratch/manx-b.log | tail',
  ]) {
    expect(findTeeLog(command, '/scratch')).toBe(undefined)
  }
})

test('several filtered pipelines append to the one log', () => {
  expect(insertTee('a | tail -1; b | head -1', LOG)?.command).toBe(
    `a | ${TEE}tail -1; b | ${TEE}head -1`,
  )
})
