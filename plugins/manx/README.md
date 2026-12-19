# manx

A Claude Code plugin for Bash pipelines that end in an output filter, such as
`cargo test 2>&1 | tail -30`. Normally you see nothing until the command
finishes, and everything the filter drops is lost.

manx asks Claude, through a short addition to the Bash tool's description, to
put a `tee` to a log in front of the final filter itself:
`cargo test 2>&1 | tee <scratchpad>/manx-cargo-test.log | tail -30`. When
Claude leaves it out, manx inserts the `tee` before the command runs. Then:

- while the command runs, the last ten lines of the log are shown under its
  tool call, keeping the output's colours and styles;
- once it finishes, the call shows the log's path;
- Claude receives the filtered output as before, plus a note naming the log
  and its size, so it can read the lines the filter left out.

Recognized filters: `tail`, `head`, `grep`, `egrep`, `fgrep`, `rg`, and `sed`
with `-n`. Commands are read with [unbash](https://github.com/webpro-nl/unbash),
a full Bash parser. A pipeline qualifies when its last stage is one of those
filters and its output reaches the command's own output: at the top level or
inside an `if`, `for`, `while`, `case`, `{ … }` or `( … )` body. Pipelines
inside `$(…)`, function definitions, background jobs, or that are themselves a
stage of a larger pipeline are left alone, as is any command that does not
parse cleanly or that reads `PIPESTATUS`.

Permission rules judge the command as Claude wrote it, so an allow rule for
`cargo test:*` still covers a pipeline manx rewrote. Auto mode judged by the
server reviews each command before manx sees it and refuses one manx changed,
asking Claude to send it again as rewritten. The tool description reduces how
often that happens, but Claude still leaves the `tee` out of some pipelines. Logs are written to the
session's scratchpad directory, or beside the transcript when there is none.

## Installing

At the prompt of a Claude Code terminal session:

```
/plugin install manx --marketplace typedrat/claude-plugins
```

From a shell:

```
claude plugin install manx --marketplace typedrat/claude-plugins
```

## Developing

The hooks module, `hooks/register.tsx`, is loaded as written. The logic it
imports lives in `src/` and is bundled with its dependencies into `hooks/lib/`
by [Bun](https://bun.sh). The bundle is committed, because installing the
plugin runs no build step.

```
bun install
bun run build          # src/ -> hooks/lib/
bun run test           # unit tests in src/*.spec.ts
bun run check-build    # fails when hooks/lib/ is out of date with src/
claude plugin test .   # hook and drawing tests, against the bundle
claude --plugin-dir .
```
