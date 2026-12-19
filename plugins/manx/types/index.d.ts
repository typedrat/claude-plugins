/** The last lines of a running call's log, as drawn under its row. */
export type LogTail = string[]

declare module 'claude-code' {
  interface PluginState {
    manx: {
      /** Keyed by the log's path. */
      tail: StateFamily<LogTail>
    }
  }
}
