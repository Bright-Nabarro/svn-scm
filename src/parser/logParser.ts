import * as xml2js from "xml2js";
import { xml2jsParseSettings } from "../common/constants";
import { ISvnLogEntry } from "../common/types";

const LOG_SEPARATOR =
  "------------------------------------------------------------------------";

function formatLocalLogDate(value: string): string {
  if (!value) {
    return "";
  }
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) {
    return value;
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const absOffset = Math.abs(offsetMinutes);
  const tz = `${sign}${pad(Math.floor(absOffset / 60))}${pad(absOffset % 60)}`;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate()
  )} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(
    date.getSeconds()
  )} ${tz}`;
}

export function formatSvnLogEntries(entries: readonly ISvnLogEntry[]): string {
  if (entries.length === 0) {
    return "";
  }
  const blocks: string[] = [];
  for (const entry of entries) {
    const author = entry.author || "(no author)";
    const date = formatLocalLogDate(entry.date);
    const msg = entry.msg ?? "";
    const msgLines = msg ? msg.split(/\r?\n/) : [];
    const lineCountLabel =
      msgLines.length === 1 ? "1 line" : `${msgLines.length} lines`;
    const lines = [
      LOG_SEPARATOR,
      `r${entry.revision} | ${author} | ${date} | ${lineCountLabel}`
    ];
    if (entry.paths && entry.paths.length > 0) {
      lines.push("Changed paths:");
      for (const item of entry.paths) {
        const copyInfo =
          item.copyfromPath && item.copyfromRev
            ? ` (from ${item.copyfromPath}:${item.copyfromRev})`
            : "";
        lines.push(`   ${item.action || "M"} ${item._}${copyInfo}`);
      }
    }
    if (msg) {
      lines.push("", msg);
    }
    blocks.push(lines.join("\n"));
  }
  return `${blocks.join("\n")}\n${LOG_SEPARATOR}\n`;
}

export async function parseSvnLog(content: string): Promise<ISvnLogEntry[]> {
  return new Promise<ISvnLogEntry[]>((resolve, reject) => {
    xml2js.parseString(content, xml2jsParseSettings, (err, result) => {
      if (err) {
        reject(err);
        return;
      }
      let transformed = [];
      if (result && Array.isArray(result.logentry)) {
        transformed = result.logentry;
      } else if (
        result &&
        typeof result.logentry === "object" &&
        result.logentry !== null
      ) {
        transformed = [result.logentry];
      }
      for (const logentry of transformed) {
        if (typeof logentry.msg !== "string") {
          logentry.msg = "";
        }
        if (logentry.paths === undefined) {
          logentry.paths = [];
        } else if (Array.isArray(logentry.paths.path)) {
          logentry.paths = logentry.paths.path;
        } else {
          logentry.paths = [logentry.paths.path];
        }
      }
      resolve(transformed);
    });
  });
}
