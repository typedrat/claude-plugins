# manx

A Claude Code plugin for Bash pipelines that end in an output filter, such as
`cargo test 2>&1 | tail -30`. Normally you see nothing until the command
finishes, and everything the filter drops is lost.

manx asks Claude, through a short addition to the Bash tool's description, to
put a `tee` to a log in front of the final filter itself:
`cargo test 2>&1 | tee <scratchpad>/manx-cargo-test.log | tail -30`. When
Claude leaves it out, manx inserts the `tee` before the command runs. Then:

- while the command runs, the last ten lines of the log are shown under its
  tool call, keeping the output's colours (plain text is drawn dim);
- once it finishes, the call shows the log's path;
- Claude receives the filtered output as before, plus a note naming the log
  and its size, so it can read the lines the filter left out.

Recognized filters: `tail`, `head`, `grep`, `egrep`, `fgrep`, `rg`, and `sed`
with `-n`. Only the last stage of a top-level pipeline is considered. Commands
run in the background, heredocs, backticks, comments and anything the parser
cannot classify with certainty run unchanged.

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

```
claude --plugin-dir plugins/manx
claude plugin test plugins/manx
```
