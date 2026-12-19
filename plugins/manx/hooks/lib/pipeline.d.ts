/**
 * Finds pipelines whose last stage is an output filter and puts a `tee` stage
 * in front of that filter, so the unfiltered stream is also written to a log.
 *
 * The scanner is deliberately conservative: anything it cannot classify with
 * certainty (heredocs, backticks, `$'…'` strings, comments, unbalanced quotes
 * or brackets) leaves the command untouched, because a wrong rewrite changes
 * what runs.
 */
/** Quotes a value as one shell word using single quotes. */
export declare function shellQuote(value: string): string;
/**
 * Inserts a `tee` of the log before every top-level pipeline's trailing
 * filter that has no `tee` in front of it already. Answers the rewritten
 * command and the first filter's name, or undefined when nothing qualifies.
 */
export declare function insertTee(command: string, logPath: string): {
    command: string;
    filter: string;
} | undefined;
/**
 * The manx log a pipeline already writes: a `tee` to `<logDir>/manx-*.log`
 * directly before a trailing filter, after at least one other stage.
 */
export declare function findTeeLog(command: string, logDir: string): {
    log: string;
    filter: string;
} | undefined;
/** Removes every `tee` stage `insertTee` added for this log. */
export declare function removeTee(command: string, logPath: string): string;
