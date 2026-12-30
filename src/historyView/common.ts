import { createHash } from "crypto";
import * as path from "path";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import {
  commands,
  env,
  MarkdownString,
  TextDocumentShowOptions,
  ThemeIcon,
  TreeItem,
  Uri,
  window
} from "vscode";
import { ISvnLogEntry, ISvnLogEntryPath } from "../common/types";
import { exists, lstat } from "../fs";
import { logLimit } from "../helpers/settingValues";
import { configuration } from "../helpers/configuration";
import { IRemoteRepository } from "../remoteRepository";
import { SvnRI } from "../svnRI";
import { tempSvnFs } from "../temp_svn_fs";
import { IHistoryRange, matchesRange } from "./historyFilter";

dayjs.extend(relativeTime);

export enum LogTreeItemKind {
  Repo = 1,
  Commit,
  CommitDetail,
  TItem
}

// svn:// or ^/ or WC-path
export class SvnPath {
  constructor(private path: string) {}
  public toString(): string {
    return this.path;
  }
}

export interface IHistoryRangeCache {
  readonly range: IHistoryRange;
  entries: ISvnLogEntry[];
}

export interface ICachedLog {
  entries: ISvnLogEntry[];
  // Uri of svn repository
  svnTarget: Uri;
  isComplete: boolean;
  repo: IRemoteRepository;
  persisted: {
    readonly commitFrom: string;
    baseRevision?: number;
    readonly userAdded?: boolean;
  };
  order: number;
  rangeCache?: IHistoryRangeCache;
}

const loadedCommitPaths = new WeakSet<ISvnLogEntry>();

export function markCommitPathsLoaded(entries: readonly ISvnLogEntry[]): void {
  for (const entry of entries) {
    loadedCommitPaths.add(entry);
  }
}

export function isEmptyRangeSvnError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const err = error as {
    svnErrorCode?: string;
    stderr?: string;
    stderrFormated?: string;
    message?: string;
  };
  const code = err.svnErrorCode ?? "";
  if (code === "E195012" || code === "E160006") {
    return true;
  }
  const text = `${err.stderrFormated ?? ""}\n${err.stderr ?? ""}\n${err.message ?? ""}`;
  return /E195012|E160006|Unable to find repository location|No such revision/i.test(
    text
  );
}

export async function fetchRangeEntries(
  cached: ICachedLog,
  range: IHistoryRange,
  options?: { readonly signal?: AbortSignal; readonly verbose?: boolean }
): Promise<ISvnLogEntry[]> {
  const target = cached.svnTarget.toString(true);
  const logOptions = {
    verbose: options?.verbose ?? false,
    signal: options?.signal
  };

  let rawEntries: ISvnLogEntry[];
  try {
    if (range.kind === "recent") {
      const latest = await cached.repo.log(
        cached.persisted.commitFrom || "HEAD",
        "1",
        range.minCount,
        target,
        logOptions
      );
      if (latest.length < range.minCount) {
        rawEntries = latest;
      } else {
        const oldest = latest[latest.length - 1];
        const oldestMs = Date.parse(oldest.date);
        const oldestRev = Number.parseInt(oldest.revision, 10);
        if (
          !Number.isNaN(oldestMs) &&
          oldestMs > range.startMs &&
          !Number.isNaN(oldestRev) &&
          oldestRev > 1
        ) {
          let extra: ISvnLogEntry[] = [];
          try {
            extra = await cached.repo.log(
              String(oldestRev - 1),
              range.svnTo,
              0,
              target,
              logOptions
            );
          } catch (extraError) {
            if (!isEmptyRangeSvnError(extraError)) {
              throw extraError;
            }
          }
          const seen = new Set(latest.map(e => e.revision));
          const extraInDay = extra.filter(entry => {
            if (seen.has(entry.revision)) {
              return false;
            }
            const ts = Date.parse(entry.date);
            return !Number.isNaN(ts) && ts >= range.startMs;
          });
          rawEntries = [...latest, ...extraInDay];
        } else {
          rawEntries = latest;
        }
      }
    } else if (range.kind === "date") {
      rawEntries = await cached.repo.log(
        range.svnFrom,
        range.svnTo,
        0,
        target,
        logOptions
      );
    } else if (range.kind === "revision") {
      try {
        rawEntries = await cached.repo.log(
          String(range.maxRevision),
          String(range.minRevision),
          0,
          target,
          logOptions
        );
      } catch (error) {
        if (!isEmptyRangeSvnError(error)) {
          throw error;
        }
        // maxRevision may exceed HEAD; retry from HEAD down to minRevision.
        try {
          rawEntries = await cached.repo.log(
            "HEAD",
            String(range.minRevision),
            0,
            target,
            logOptions
          );
        } catch (retryError) {
          if (isEmptyRangeSvnError(retryError)) {
            rawEntries = [];
          } else {
            throw retryError;
          }
        }
      }
    } else {
      rawEntries = await cached.repo.log(
        cached.persisted.commitFrom || "HEAD",
        "1",
        0,
        target,
        logOptions
      );
    }
  } catch (error) {
    if (isEmptyRangeSvnError(error)) {
      rawEntries = [];
    } else {
      throw error;
    }
  }

  if (logOptions.verbose) {
    markCommitPathsLoaded(rawEntries);
  }

  return rawEntries.filter(entry => matchesRange(entry, range));
}

export async function ensureCommitPaths(
  cached: ICachedLog,
  commit: ISvnLogEntry
): Promise<ISvnLogEntryPath[]> {
  if (commit.paths.length > 0 || loadedCommitPaths.has(commit)) {
    return commit.paths;
  }
  const fetched = await cached.repo.log(
    commit.revision,
    commit.revision,
    1,
    cached.svnTarget.toString(true),
    { verbose: true }
  );
  commit.paths = fetched[0]?.paths ?? [];
  loadedCommitPaths.add(commit);
  return commit.paths;
}

type TreeItemData = ISvnLogEntry | ISvnLogEntryPath | SvnPath | TreeItem;

export interface ILogTreeItem {
  readonly kind: LogTreeItemKind;
  data: TreeItemData;
  readonly parent?: ILogTreeItem;
}

export function transform(
  array: TreeItemData[],
  kind: LogTreeItemKind,
  parent?: ILogTreeItem
): ILogTreeItem[] {
  return array.map(data => {
    return { kind, data, parent };
  });
}

export function appendRangeFooterItems(
  result: ILogTreeItem[],
  rangeLabel: string,
  matchedCount: number,
  selectRangeCommand: string,
  parent?: ILogTreeItem
): void {
  if (matchedCount === 0) {
    const emptyItem = new TreeItem(`No matching commits in ${rangeLabel}`);
    emptyItem.iconPath = new ThemeIcon("info");
    result.push({ kind: LogTreeItemKind.TItem, data: emptyItem, parent });
  }

  const changeRangeItem = new TreeItem(
    `Change / Expand Range (${rangeLabel})...`
  );
  changeRangeItem.tooltip =
    "Choose a wider date/revision range or load all history";
  changeRangeItem.command = {
    command: selectRangeCommand,
    title: "Select history range"
  };
  changeRangeItem.iconPath = new ThemeIcon("calendar");
  result.push({ kind: LogTreeItemKind.TItem, data: changeRangeItem, parent });
}

export function appendBrowseFooterItems(
  result: ILogTreeItem[],
  limit: number,
  refreshArgs: unknown[],
  commandIds: {
    readonly refresh: string;
    readonly selectRange: string;
    readonly loadAll: string;
  },
  parent?: ILogTreeItem
): void {
  const loadMoreItem = new TreeItem(`Load another ${limit} revisions`);
  loadMoreItem.tooltip = "Paging size may be adjusted using log.length setting";
  loadMoreItem.command = {
    command: commandIds.refresh,
    arguments: refreshArgs,
    title: "refresh element"
  };
  loadMoreItem.iconPath = new ThemeIcon("unfold");
  result.push({ kind: LogTreeItemKind.TItem, data: loadMoreItem, parent });

  const rangeItem = new TreeItem("Load by Date / Revision Range...");
  rangeItem.tooltip = "Load commits within a closed date or revision interval";
  rangeItem.command = {
    command: commandIds.selectRange,
    title: "Select history range"
  };
  rangeItem.iconPath = new ThemeIcon("calendar");
  result.push({ kind: LogTreeItemKind.TItem, data: rangeItem, parent });

  const loadAllItem = new TreeItem("Load All History");
  loadAllItem.tooltip =
    "Load all commits down to r1 (can be cancelled at any time)";
  loadAllItem.command = {
    command: commandIds.loadAll,
    title: "Load all history"
  };
  loadAllItem.iconPath = new ThemeIcon("cloud-download");
  result.push({ kind: LogTreeItemKind.TItem, data: loadAllItem, parent });
}

export function getIconObject(iconName: string): { light: Uri; dark: Uri } {
  // XXX Maybe use full path to extension?
  // Path needs to be relative from out/
  const iconsRootPath = path.join(__dirname, "..", "icons");
  const toUri = (theme: string) =>
    Uri.file(path.join(iconsRootPath, theme, `${iconName}.svg`));
  return {
    light: toUri("light"),
    dark: toUri("dark")
  };
}

export function findCachedCommit(
  cached: ICachedLog | undefined,
  revision: string
): ISvnLogEntry | undefined {
  if (!cached) {
    return undefined;
  }
  return (
    cached.rangeCache?.entries.find(entry => entry.revision === revision) ??
    cached.entries.find(entry => entry.revision === revision)
  );
}

export async function copyCommitToClipboard(
  what: "msg" | "revision",
  item: ILogTreeItem | string,
  resolveCommit?: (revision: string) => ISvnLogEntry | undefined
): Promise<void> {
  const clipboard = (env as any).clipboard;
  if (clipboard === undefined) {
    window.showErrorMessage("Clipboard is supported in VS Code 1.30 and newer");
    return;
  }
  if (typeof item === "string") {
    if (what === "revision") {
      await clipboard.writeText(item);
      return;
    }
    const commit = resolveCommit?.(item);
    if (commit) {
      await clipboard.writeText(commit.msg);
    }
    return;
  }
  if (item && item.kind === LogTreeItemKind.Commit) {
    const commit = item.data as ISvnLogEntry;
    await clipboard.writeText(commit[what]);
  }
}

function needFetch(
  cached: ISvnLogEntry[],
  fetched: ISvnLogEntry[],
  limit: number
): boolean {
  if (cached.length && cached[cached.length - 1].revision === "1") {
    return false;
  }
  if (fetched.length === 0 || fetched[fetched.length - 1].revision === "1") {
    return false;
  }
  if (fetched.length < limit) {
    return false;
  }
  return true;
}

export function insertBaseMarker(
  item: ICachedLog,
  entries: ISvnLogEntry[],
  out: ILogTreeItem[]
): TreeItem | undefined {
  const baseRev = item.persisted.baseRevision;
  if (
    entries.length &&
    baseRev &&
    parseInt(entries[0].revision, 10) > baseRev
  ) {
    let i = 1;
    while (entries.length > i && parseInt(entries[i].revision, 10) > baseRev) {
      i++;
    }
    const titem = new TreeItem("BASE");
    titem.tooltip = "Log entries above do not exist in working copy";
    out.splice(i, 0, { kind: LogTreeItemKind.TItem, data: titem });
  }
  return undefined;
}

export async function checkIfFile(
  e: SvnRI,
  local: boolean
): Promise<boolean | undefined> {
  if (e.localFullPath === undefined) {
    if (local) {
      window.showErrorMessage("No working copy for this path");
    }
    return undefined;
  }
  let stat;
  try {
    stat = await lstat(e.localFullPath.fsPath);
  } catch {
    window.showWarningMessage(
      "Not available from this working copy: " + e.localFullPath
    );
    return false;
  }
  if (!stat.isFile()) {
    window.showErrorMessage("This target is not a file");
    return false;
  }
  return true;
}

export function getLimit(): number {
  return logLimit(configuration.get("log.length"));
}

/// @note: cached.svnTarget should be valid
export async function fetchMore(
  cached: ICachedLog,
  options?: { readonly verbose?: boolean }
) {
  let rfrom = cached.persisted.commitFrom;
  const entries = cached.entries;
  if (entries.length) {
    rfrom = entries[entries.length - 1].revision;
    rfrom = (Number.parseInt(rfrom, 10) - 1).toString();
  }
  const limit = getLimit();
  const verbose = options?.verbose ?? true;
  const moreCommits = await cached.repo.log(
    rfrom,
    "1",
    limit,
    cached.svnTarget.toString(true),
    { verbose }
  );
  if (verbose) {
    markCommitPathsLoaded(moreCommits);
  }
  if (!needFetch(entries, moreCommits, limit)) {
    cached.isComplete = true;
  }
  entries.push(...moreCommits);
}

function md5(s: string): string {
  const data = createHash("md5");
  data.write(s);
  return data.digest().toString("hex");
}

export function getCommitIcon(
  author: string,
  size: number = 16
): Uri | { light: Uri; dark: Uri } | ThemeIcon {
  if (
    (!configuration.get("gravatars.enabled", true) as boolean) ||
    author === undefined
  ) {
    return new ThemeIcon("git-commit");
  }

  const gravitarUrl = configuration
    .get("gravatar.icon_url", "")
    .replace("<AUTHOR>", author)
    .replace("<AUTHOR_MD5>", md5(author))
    .replace("<SIZE>", size.toString());

  return Uri.parse(gravitarUrl);
}

export function getCommitDescription(commit: ISvnLogEntry): string {
  const relativeDate = dayjs(commit.date).fromNow();
  return `r${commit.revision}, ${relativeDate} by ${commit.author}`;
}

export function getCommitLabel(commit: ISvnLogEntry): string {
  if (!commit.msg) {
    return "<blank>";
  }
  return commit.msg.split(/\r?\n/, 1)[0];
}

export interface ICommitTooltipActions {
  readonly copyRevisionCommand: string;
  readonly copyMessageCommand: string;
  readonly copyMessageArgs: readonly unknown[];
}

function appendMultilineMarkdownText(md: MarkdownString, value: string): void {
  const lines = value.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    if (index > 0) {
      md.appendMarkdown("  \n");
    }
    md.appendText(lines[index]);
  }
}

export function getCommitToolTip(
  commit: ISvnLogEntry,
  actions: ICommitTooltipActions
): MarkdownString {
  let date = commit.date;
  if (!isNaN(Date.parse(date))) {
    date = new Date(date).toLocaleString();
  }
  const md = new MarkdownString("", true);
  md.appendMarkdown("$(account) **");
  md.appendText(commit.author || "unknown");
  md.appendMarkdown("**");
  if (date) {
    md.appendMarkdown(" · ");
    md.appendText(date);
  }
  md.appendMarkdown(` · \`r${commit.revision}\``);

  const message = commit.msg?.trim();
  md.appendMarkdown("\n\n---\n\n");
  if (message) {
    appendMultilineMarkdownText(md, message);
  } else {
    md.appendMarkdown("*(no commit message)*");
  }

  const copyRevArgs = encodeURIComponent(JSON.stringify([commit.revision]));
  const copyMsgArgs = encodeURIComponent(
    JSON.stringify(actions.copyMessageArgs)
  );
  md.appendMarkdown(
    `\n\n---\n\n[$(copy) Copy r${commit.revision}](command:${actions.copyRevisionCommand}?${copyRevArgs}) · [$(copy) Copy Message](command:${actions.copyMessageCommand}?${copyMsgArgs})`
  );
  md.isTrusted = {
    enabledCommands: [actions.copyRevisionCommand, actions.copyMessageCommand]
  };
  return md;
}

function resolveLocalUri(repo: IRemoteRepository, arg: Uri): Uri | undefined {
  try {
    return repo.getPathNormalizer().parse(arg.toString(true)).localFullPath;
  } catch {
    return undefined;
  }
}

async function downloadFile(
  repo: IRemoteRepository,
  arg: Uri,
  revision: string
): Promise<Uri> {
  const localPath = resolveLocalUri(repo, arg);
  if (revision === "BASE") {
    if (localPath === undefined || !(await exists(localPath.fsPath))) {
      const errorMsg =
        "BASE revision doesn't exist for " +
        (localPath ? localPath.fsPath : "remote path");
      window.showErrorMessage(errorMsg);
      throw new Error(errorMsg);
    }
    return localPath;
  }
  let out;
  try {
    out = await repo.show(arg, revision);
  } catch (e) {
    window.showErrorMessage("Failed to open path");
    throw e;
  }
  return tempSvnFs.createTempSvnRevisionFile(arg, revision, out, localPath);
}

export async function openDiff(
  repo: IRemoteRepository,
  arg1: Uri,
  r1: string,
  r2: string,
  arg2?: Uri
) {
  const uri1 = await downloadFile(repo, arg1, r1);
  const uri2 = await downloadFile(repo, arg2 || arg1, r2);
  const opts: TextDocumentShowOptions = {
    preview: true
  };
  const title = `${path.basename(arg1.path)} (${r1} : ${r2})`;
  return commands.executeCommand<void>("vscode.diff", uri1, uri2, title, opts);
}

export async function openFileRemote(
  repo: IRemoteRepository,
  arg: Uri,
  against: string
) {
  let out;
  try {
    out = await repo.show(arg, against);
  } catch {
    window.showErrorMessage("Failed to open path");
    return;
  }
  const localUri = await tempSvnFs.createTempSvnRevisionFile(
    arg,
    against,
    out,
    resolveLocalUri(repo, arg)
  );
  const opts: TextDocumentShowOptions = {
    preview: true
  };
  return commands.executeCommand<void>("vscode.open", localUri, opts);
}
