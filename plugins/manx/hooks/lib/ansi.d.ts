/**
 * Turns a line of terminal output into text segments with the styles its SGR
 * escape sequences set, since drawn text may hold no escape sequences itself.
 * Every other escape sequence and control character is dropped.
 */
export type Style = {
    color?: string;
    backgroundColor?: string;
    bold?: boolean;
    dimColor?: boolean;
    italic?: boolean;
    underline?: boolean;
    inverse?: boolean;
    strikethrough?: boolean;
};
export type Segment = {
    text: string;
    style: Style;
};
export declare function styledSegments(line: string): Segment[];
