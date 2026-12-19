// src/pipeline.ts
var FILTERS = new Set(["tail", "head", "grep", "egrep", "fgrep", "rg", "sed"]);
var ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
function shellQuote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
function teeStage(logPath) {
  return `tee -a ${shellQuote(logPath)} | `;
}
function scanPipelines(command) {
  if (command.includes("<<") || command.includes("`") || command.includes("$'"))
    return;
  const pipelines = [];
  let stageStarts = [0];
  const stack = [];
  const finish = (end, next) => {
    pipelines.push({ stageStarts, end });
    stageStarts = [next];
  };
  for (let i = 0;i < command.length; i++) {
    const c = command[i];
    const next = command[i + 1];
    if (stack.at(-1) === '"') {
      if (c === "\\")
        i++;
      else if (c === '"')
        stack.pop();
      else if (c === "$" && (next === "(" || next === "{")) {
        stack.push(next);
        i++;
      }
      continue;
    }
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === "'") {
      const close = command.indexOf("'", i + 1);
      if (close === -1)
        return;
      i = close;
      continue;
    }
    if (c === '"' || c === "(" || c === "{") {
      stack.push(c);
      continue;
    }
    if (c === ")" || c === "}") {
      if (stack.pop() !== (c === ")" ? "(" : "{"))
        return;
      continue;
    }
    if (c === "#" && (i === 0 || /\s/.test(command[i - 1] ?? "")))
      return;
    if (stack.length > 0)
      continue;
    if (c === "|") {
      if (command[i - 1] === ">")
        continue;
      if (next === "|") {
        finish(i, i + 2);
        i++;
      } else if (next === "&") {
        stageStarts.push(i + 2);
        i++;
      } else {
        stageStarts.push(i + 1);
      }
    } else if (c === "&") {
      if (next === "|" || next === "!")
        return;
      const isRedirection = command[i - 1] === ">" || command[i - 1] === "<" || next === ">";
      if (isRedirection)
        continue;
      const width = next === "&" ? 2 : 1;
      finish(i, i + width);
      i += width - 1;
    } else if (c === ";" || c === `
`) {
      finish(i, i + 1);
    }
  }
  if (stack.length !== 0)
    return;
  finish(command.length, command.length);
  return pipelines;
}
function filterOf(stage) {
  const words = stage.trim().split(/\s+/);
  let index = 0;
  while (ASSIGNMENT.test(words[index] ?? ""))
    index++;
  const name = words[index]?.split("/").pop();
  if (name === undefined || !FILTERS.has(name))
    return;
  if (name === "sed" && !words.slice(index + 1).some((word) => /^-[A-Za-z]*n/.test(word))) {
    return;
  }
  return name;
}
function trailingFilters(command) {
  const pipelines = scanPipelines(command);
  if (pipelines === undefined)
    return;
  const found = [];
  for (const { stageStarts, end } of pipelines) {
    const start = stageStarts.at(-1);
    const previousStart = stageStarts.at(-2);
    if (start === undefined || previousStart === undefined)
      continue;
    const filter = filterOf(command.slice(start, end));
    if (filter === undefined)
      continue;
    found.push({
      at: start + command.slice(start, end).search(/\S/),
      filter,
      previous: command.slice(previousStart, start).replace(/\|&?$/, ""),
      isPreviousFirst: stageStarts.length === 2
    });
  }
  return found;
}
function teeTarget(stage) {
  const match = /^tee\s+(?:-a\s+)?(?:'([^']*)'|"([^"$`\\]*)"|([^\s'"$`\\;|&<>]+))$/.exec(stage.trim());
  return match === null ? undefined : match[1] ?? match[2] ?? match[3];
}
function insertTee(command, logPath) {
  if (/\b(PIPESTATUS|pipestatus)\b/.test(command))
    return;
  const insertions = (trailingFilters(command) ?? []).filter(({ previous }) => !/^tee(\s|$)/.test(previous.trim()));
  const [first] = insertions;
  if (first === undefined)
    return;
  let rewritten = command;
  for (const { at } of [...insertions].reverse()) {
    rewritten = rewritten.slice(0, at) + teeStage(logPath) + rewritten.slice(at);
  }
  return { command: rewritten, filter: first.filter };
}
function findTeeLog(command, logDir) {
  for (const { filter, previous, isPreviousFirst } of trailingFilters(command) ?? []) {
    if (isPreviousFirst)
      continue;
    const log = teeTarget(previous);
    if (log === undefined || !log.startsWith(`${logDir}/`))
      continue;
    if (/^manx-[^/]+\.log$/.test(log.slice(logDir.length + 1)))
      return { log, filter };
  }
  return;
}
function removeTee(command, logPath) {
  return command.replaceAll(teeStage(logPath), "");
}
// src/ansi.ts
var BASIC = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
var BRIGHT = [
  "#7f7f7f",
  "#ff0000",
  "#00ff00",
  "#ffff00",
  "#5c5cff",
  "#ff00ff",
  "#00ffff",
  "#ffffff"
];
function hex(r, g, b) {
  return `#${[r, g, b].map((value) => Math.max(0, Math.min(255, value)).toString(16).padStart(2, "0")).join("")}`;
}
function paletteColor(index) {
  if (!Number.isInteger(index) || index < 0 || index > 255)
    return;
  if (index < 8)
    return BASIC[index];
  if (index < 16)
    return BRIGHT[index - 8];
  if (index < 232) {
    const levels = [0, 95, 135, 175, 215, 255];
    const offset = index - 16;
    return hex(levels[Math.floor(offset / 36)] ?? 0, levels[Math.floor(offset / 6) % 6] ?? 0, levels[offset % 6] ?? 0);
  }
  const level = 8 + (index - 232) * 10;
  return hex(level, level, level);
}
function applySgr(style, parameters) {
  const codes = parameters === "" ? [0] : parameters.split(/[;:]/).map((code) => Number(code || 0));
  let next = { ...style };
  for (let i = 0;i < codes.length; i++) {
    const code = codes[i] ?? 0;
    if (code === 0)
      next = {};
    else if (code === 1)
      next.bold = true;
    else if (code === 2)
      next.dimColor = true;
    else if (code === 3)
      next.italic = true;
    else if (code === 4)
      next.underline = true;
    else if (code === 7)
      next.inverse = true;
    else if (code === 9)
      next.strikethrough = true;
    else if (code === 22) {
      delete next.bold;
      delete next.dimColor;
    } else if (code === 23)
      delete next.italic;
    else if (code === 24)
      delete next.underline;
    else if (code === 27)
      delete next.inverse;
    else if (code === 29)
      delete next.strikethrough;
    else if (code >= 30 && code <= 37)
      next.color = BASIC[code - 30];
    else if (code === 39)
      delete next.color;
    else if (code >= 40 && code <= 47)
      next.backgroundColor = BASIC[code - 40];
    else if (code === 49)
      delete next.backgroundColor;
    else if (code >= 90 && code <= 97)
      next.color = BRIGHT[code - 90];
    else if (code >= 100 && code <= 107)
      next.backgroundColor = BRIGHT[code - 100];
    else if (code === 38 || code === 48) {
      const key = code === 38 ? "color" : "backgroundColor";
      let value;
      if (codes[i + 1] === 5) {
        value = paletteColor(codes[i + 2] ?? -1);
        i += 2;
      } else if (codes[i + 1] === 2) {
        value = hex(codes[i + 2] ?? 0, codes[i + 3] ?? 0, codes[i + 4] ?? 0);
        i += 4;
      }
      if (value !== undefined)
        next[key] = value;
    }
  }
  return next;
}
var ESCAPE = /\x1b(?:\[([0-?]*)([ -/]*)([@-~])|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[ -/]*[0-~]?)/y;
var CONTROL = /[\x00-\x08\x0b-\x1f\x7f]/g;
function styledSegments(line) {
  let segments = [];
  let style = {};
  const add = (text) => {
    const visible = text.replace(CONTROL, "");
    if (visible === "")
      return;
    const last = segments.at(-1);
    if (last !== undefined && JSON.stringify(last.style) === JSON.stringify(style)) {
      last.text += visible;
    } else {
      segments.push({ text: visible, style: { ...style } });
    }
  };
  let start = 0;
  for (let i = 0;i < line.length; i++) {
    const c = line[i];
    if (c === "\r") {
      segments = [];
      start = i + 1;
    } else if (c === "\x1B") {
      add(line.slice(start, i));
      ESCAPE.lastIndex = i;
      const match = ESCAPE.exec(line);
      const length = match?.[0].length ?? 1;
      if (match?.[3] === "m" && match[2] === "")
        style = applySgr(style, match[1] ?? "");
      i += length - 1;
      start = i + 1;
    }
  }
  add(line.slice(start));
  return segments;
}
export {
  findTeeLog,
  insertTee,
  removeTee,
  shellQuote,
  styledSegments
};
