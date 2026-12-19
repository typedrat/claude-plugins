import { expect, test } from 'claude-code/testing'
import { styledSegments } from './ansi'

test('plain text is one unstyled segment', () => {
  expect(styledSegments('plain')).toEqual([{ text: 'plain', style: {} }])
})

test('basic colours use names that follow the terminal palette', () => {
  expect(styledSegments('\x1b[32mgreen\x1b[0m rest')).toEqual([
    { text: 'green', style: { color: 'green' } },
    { text: ' rest', style: {} },
  ])
  expect(styledSegments('\x1b[44mx')).toEqual([{ text: 'x', style: { backgroundColor: 'blue' } }])
})

test('attributes combine and reset one at a time', () => {
  expect(styledSegments('\x1b[1;31merr\x1b[22m x\x1b[39my')).toEqual([
    { text: 'err', style: { bold: true, color: 'red' } },
    { text: ' x', style: { color: 'red' } },
    { text: 'y', style: {} },
  ])
  expect(styledSegments('\x1b[2;3;4;7;9mx\x1b[mz')).toEqual([
    {
      text: 'x',
      style: { dimColor: true, italic: true, underline: true, inverse: true, strikethrough: true },
    },
    { text: 'z', style: {} },
  ])
})

test('bright, 256-colour and 24-bit colours become hex', () => {
  expect(styledSegments('\x1b[91mx')).toEqual([{ text: 'x', style: { color: '#ff0000' } }])
  expect(styledSegments('\x1b[38;5;208mx')).toEqual([{ text: 'x', style: { color: '#ff8700' } }])
  expect(styledSegments('\x1b[38;5;244mx')).toEqual([{ text: 'x', style: { color: '#808080' } }])
  expect(styledSegments('\x1b[38;5;1mx')).toEqual([{ text: 'x', style: { color: 'red' } }])
  expect(styledSegments('\x1b[48;2;1;2;255mx')).toEqual([
    { text: 'x', style: { backgroundColor: '#0102ff' } },
  ])
})

test('links, other escapes and control characters are dropped', () => {
  expect(styledSegments('\x1b]8;;https://x\x07link\x1b]8;;\x07')).toEqual([
    { text: 'link', style: {} },
  ])
  expect(styledSegments('a\x1b[2Kb\x08c\x1b7')).toEqual([{ text: 'abc', style: {} }])
})

test('text a carriage return overwrote is dropped', () => {
  expect(styledSegments('\x1b[33mprogress 10%\rprogress 100%')).toEqual([
    { text: 'progress 100%', style: { color: 'yellow' } },
  ])
})

test('an empty line is no segments', () => {
  expect(styledSegments('')).toEqual([])
  expect(styledSegments('\x1b[0m')).toEqual([])
})
