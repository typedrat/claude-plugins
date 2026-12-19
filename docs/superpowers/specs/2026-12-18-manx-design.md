# manx: design

## Intent

When the model runs `long-command | tail -30` (or `| grep …`, `| head …`), the
person sees nothing until the command ends, and everything the filter drops is
lost to both of them. manx is a Claude Code plugin (a mod: a hooks module) that
rewrites such commands so the unfiltered stream is kept in a log file. The
person watches that file live under the running tool call; the model gets the
filtered result plus the log's path, and reads the rest later if it needs to,
the same way oversized tool output is already persisted.

## Goals

- Rewrite `… | F args` to `… | tee <log> | F args` when the last stage of a
  pipeline is a recognized filter: `tail`, `head`, `grep`/`egrep`/`fgrep`,
  `rg`, `sed -n`.
- Show the last ~10 lines of the log under the running Bash row, refreshed
  about twice a second; once the call ends, show the log's path instead.
- Append to the model's result one line: `Full output (N lines) saved to <log>`.
- Permission checks judge the command the model wrote, not the rewrite, so
  the person's allow rules keep working and no new prompts appear for `tee`.

## Non-goals

- Changing commands that are not of this shape, background commands
  (`run_in_background`), or filters in the middle of a pipeline.
- A separate pane.

## Anti-goals

- Any change in what the command does or returns. Exit status, the filtered
  output, and early termination stay as they were. Plain `tee` (not `tee -p`)
  dies on SIGPIPE when `head` exits, so `yes | head` still stops; its log ends
  at that point.
- Rewriting a command the parser is not certain about. Ambiguity means the
  command passes through untouched.

## Constraints

- The mod API rewrites `command` at `tool.call`, which runs before
  `tool.check`; the original is restored for the permission verdict by a
  `tool.check` hook keyed on `tool_use_id`.
- Logs go in the session's tool-results folder (beside the transcript), as
  `manx-<tool_use_id>.log`; the scratchpad is the fallback.

## Approaches

1. **Rewrite with `tee`, render under the tool row** (chosen). Uses only the
   Bash tool's normal run path; the live view is a `ToolUse` render hook
   polling the log with `$.fs`.
2. Run the command ourselves via `$.process.spawn` at `tool.run`. Full control
   of streams, but loses the Bash tool's sandbox, cwd tracking, timeouts and
   backgrounding.
3. Live view in a pane. Rejected by the person in favour of output under the
   running call.

## Packaging

The repository `typedrat/claude-plugins` (public) is a marketplace for
several plugins: `.claude-plugin/marketplace.json` at its root lists each one,
and manx lives in `plugins/manx/` (`source: "./plugins/manx"`). During
development it is loaded through a link from this session's mods folder, so
it hot-reloads.

## Left to the builder

The shell tokenizer: enough to split top-level `|`, `&&`, `||`, `;` outside
quotes, `$(…)`, backticks, braces and subshells, and to bail out on heredocs
or anything it does not recognize.

## Revision: Claude writes the tee (2026-12-18)

A live test in a session judged by server-side auto mode showed that the
server reviews each call as the model wrote it, before any client hook runs,
and refuses a call whose input a hook changed afterwards. Silent rewriting
therefore costs a refused call and a resend for every filtered pipeline.

The person chose this direction:

- manx adds a system-prompt section telling Claude to put
  `tee <log directory>/manx-<name>.log` before a trailing filter itself, so the
  reviewed command is the one that runs.
- manx recognises a pipeline whose trailing filter is preceded by a `tee` to a
  `manx-*.log` file in its log directory, and gives that call the live view and
  the model note, exactly as for a rewrite.
- Silent rewriting stays as the fallback when Claude leaves the tee out; it
  never rewrites a pipeline whose filter already has a `tee` stage in front.
- The note is added only to a call that ran without error.

The instruction lives in the Bash tool's description (`tool.describe`), not a
system-prompt section: another plugin in the person's setup skips
`prompt.compose` hooks beneath it. Inserted tees append (`tee -a`) to a log
emptied before the command runs, so several pipelines in one command, or one
in a loop, all keep their output.

After the final review: the model note is added whenever the log is not
empty, errors included (a `grep` that matches nothing exits 1, and a failing
command's output matters most); a call refused before it ran leaves an empty
log and gets none. The live view strips escape sequences and other control
characters, and one timer polls every running log, publishing changes through
plugin state so only the affected rows redraw.

Colour in the live view: drawn text may hold no escape sequences, so manx
reads SGR sequences and draws each styled run as its own Text with the
matching props. The eight basic colours keep their names (following the
person's terminal palette); bright, 256-colour and 24-bit colours become hex.
Plain text is drawn in the default colour, not dimmed. Every other
escape sequence and control character is dropped, and text a carriage return
overwrote is not shown.

Parsing with unbash: the hand-written scanner is replaced by unbash, a Bash
parser, so `case` patterns, loops, conditionals and heredocs are read as Bash
reads them. A pipeline qualifies anywhere its output reaches the command's
output (the top-level list and the bodies of compound commands), never inside
a substitution, a function definition, a background job, or as a stage of a
larger pipeline. A command with any parse error is left as it is. `tee`
targets are read from parsed words, and one that would expand (parameters,
globs, braces) is not taken for a manx log. The logic lives in `src/` and is
bundled with Bun into `hooks/lib/`, which is committed; `hooks/register.tsx`
stays source, because the hooks loader reads it statically.
