import { disposeResources, registerResources } from "../lifecycle";
import * as path from "path";
import {
  commands,
  Disposable,
  Event,
  EventEmitter,
  InputBox,
  ProgressLocation,
  ThemeIcon,
  TreeDataProvider,
  TreeItem,
  TreeItemCollapsibleState,
  TreeView,
  Uri,
  window,
  workspace
} from "vscode";
import {
  RepositoryChangeEvent,
  ISvnLogEntry,
  ISvnLogEntryPath
} from "../common/types";
import { exists } from "../fs";
import { SourceControlManager } from "../source_control_manager";
import { IRemoteRepository } from "../remoteRepository";
import { Repository } from "../repository";
import { getDisplayErrorMessage } from "../svnError";
import { SvnCancellationError } from "../svnProcess";
import { unwrap } from "../util";
import {
  checkIfFile,
  copyCommitToClipboard,
  ensureCommitPaths,
  fetchMore,
  fetchRangeEntries,
  getCommitIcon,
  getCommitLabel,
  getCommitToolTip,
  getIconObject,
  getLimit,
  ICachedLog,
  ILogTreeItem,
  insertBaseMarker,
  LogTreeItemKind,
  openDiff,
  openFileRemote,
  SvnPath,
  transform,
  getCommitDescription
} from "./common";
import {
  createAllHistoryRange,
  createDefaultSearchRange,
  formatHistoryFilterDescription,
  formatHistoryFilterMessage,
  IHistoryFilter,
  IHistoryRange,
  isHistoryFilterActive,
  matchesHistoryFilter
} from "./historyFilter";
import {
  promptClearHistoryFilter,
  promptHistoryKeyword,
  promptHistoryRange
} from "./historyFilterUI";

function getActionIcon(action: string) {
  let name: string | undefined;
  switch (action) {
    case "A":
      name = "status-added";
      break;
    case "D":
      name = "status-deleted";
      break;
    case "M":
      name = "status-modified";
      break;
    case "R":
      name = "status-renamed";
      break;
  }
  if (name === undefined) {
    return undefined;
  }
  return getIconObject(name);
}

export class RepoLogProvider
  implements TreeDataProvider<ILogTreeItem>, Disposable
{
  private _onDidChangeTreeData: EventEmitter<ILogTreeItem | undefined> =
    new EventEmitter<ILogTreeItem | undefined>();
  public readonly onDidChangeTreeData: Event<ILogTreeItem | undefined> =
    this._onDidChangeTreeData.event;
  // TODO on-disk cache?
  private readonly logCache: Map<string, ICachedLog> = new Map();
  private _dispose: Disposable[] = [];
  private readonly inputBoxes = new Set<InputBox>();
  private treeView?: TreeView<ILogTreeItem>;
  private filter: IHistoryFilter = {};
  private rangeAutoApplied = false;
  private activeRangeLoad?: AbortController;
  private disposed = false;

  private isSingleAutoRepository(): boolean {
    if (this.logCache.size !== 1) {
      return false;
    }
    const only = this.logCache.values().next().value;
    return Boolean(only && !only.persisted.userAdded);
  }

  private getCached(maybeItem?: ILogTreeItem): ICachedLog {
    if (maybeItem === undefined) {
      if (this.logCache.size === 1) {
        return unwrap(this.logCache.values().next().value);
      }
      throw new Error("Cannot unwrap");
    }
    if (maybeItem.data instanceof SvnPath) {
      return unwrap(this.logCache.get(maybeItem.data.toString()));
    }
    return this.getCached(maybeItem.parent);
  }

  constructor(private sourceControlManager: SourceControlManager) {
    this.refresh();
    registerResources(
      this._dispose,
      () => {
        const view = window.createTreeView("repolog", {
          treeDataProvider: this,
          showCollapseAll: true
        });
        this.treeView = view;
        return view;
      },
      () =>
        commands.registerCommand("svn.repolog.filter", this.filterCmd, this),
      () =>
        commands.registerCommand(
          "svn.repolog.selectRange",
          this.selectRangeCmd,
          this
        ),
      () =>
        commands.registerCommand("svn.repolog.loadAll", this.loadAllCmd, this),
      () =>
        commands.registerCommand(
          "svn.repolog.clearFilter",
          this.clearFilterCmd,
          this
        ),
      () =>
        commands.registerCommand(
          "svn.repolog.copymsg",
          async (item: ILogTreeItem) => copyCommitToClipboard("msg", item)
        ),
      () =>
        commands.registerCommand(
          "svn.repolog.copyrevision",
          async (item: ILogTreeItem) => copyCommitToClipboard("revision", item)
        ),
      () =>
        commands.registerCommand(
          "svn.repolog.addrepolike",
          this.addRepolikeGui,
          this
        ),
      () =>
        commands.registerCommand("svn.repolog.remove", this.removeRepo, this),
      () =>
        commands.registerCommand(
          "svn.repolog.openFileRemote",
          this.openFileRemoteCmd,
          this
        ),
      () =>
        commands.registerCommand(
          "svn.repolog.openDiff",
          this.openDiffCmd,
          this
        ),
      () =>
        commands.registerCommand(
          "svn.repolog.openFileLocal",
          this.openFileLocal,
          this
        ),
      () => commands.registerCommand("svn.repolog.refresh", this.refresh, this),
      () =>
        this.sourceControlManager.onDidOpenRepository(repository => {
          this.cacheRepository(repository, undefined, true);
          this._onDidChangeTreeData.fire(undefined);
        }),
      () =>
        this.sourceControlManager.onDidCloseRepository(repository => {
          this.removeCachedRepository(repository);
        }),
      () =>
        this.sourceControlManager.onDidChangeRepository(
          (event: RepositoryChangeEvent) => {
            this.refreshRepository(event.repository);
          }
        )
    );
  }

  public dispose() {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.activeRangeLoad?.abort();
    this.activeRangeLoad = undefined;
    if (this.treeView) {
      void commands.executeCommand("setContext", "svn.repolog.filtered", false);
      this.treeView = undefined;
    }
    const resources = [
      { dispose: () => this._onDidChangeTreeData.dispose() },
      { dispose: () => this.logCache.clear() },
      ...this._dispose,
      ...this.inputBoxes
    ];
    this.inputBoxes.clear();
    this._dispose = [];
    disposeResources(resources);
  }

  private updateViewState(): void {
    const active = isHistoryFilterActive(this.filter);
    if (this.treeView) {
      let stats: { matched: number; loaded: number } | undefined;
      if (this.filter?.range) {
        let loaded = 0;
        let matched = 0;
        for (const cached of this.logCache.values()) {
          const entries = cached.rangeCache?.entries ?? [];
          loaded += entries.length;
          for (const entry of entries) {
            if (matchesHistoryFilter(entry, this.filter)) {
              matched += 1;
            }
          }
        }
        stats = { matched, loaded };
      }
      this.treeView.message = formatHistoryFilterMessage(this.filter, stats);
      this.treeView.description = formatHistoryFilterDescription(
        this.filter,
        stats
      );
      void commands.executeCommand(
        "setContext",
        "svn.repolog.filtered",
        active
      );
    }
  }

  private async revealSingleRepository(): Promise<void> {
    if (
      !this.treeView ||
      this.logCache.size !== 1 ||
      this.isSingleAutoRepository()
    ) {
      return;
    }
    const [onlyKey] = this.logCache.keys();
    const repoItem: ILogTreeItem = {
      kind: LogTreeItemKind.Repo,
      data: new SvnPath(onlyKey)
    };
    try {
      await this.treeView.reveal(repoItem, {
        expand: true,
        focus: false,
        select: false
      });
    } catch {
      // Ignore if tree view is hidden or not yet visible.
    }
  }

  public async applyRangeFilter(
    range: IHistoryRange,
    options?: { readonly keyword?: string; readonly autoApplied?: boolean }
  ): Promise<boolean> {
    if (this.disposed || this.logCache.size === 0) {
      return false;
    }

    this.activeRangeLoad?.abort();
    const controller = new AbortController();
    this.activeRangeLoad = controller;

    const loadedMap = new Map<ICachedLog, ISvnLogEntry[]>();
    let cancelled = false;

    try {
      await window.withProgress(
        {
          location: ProgressLocation.Notification,
          title: `Loading SVN History (${range.label})`,
          cancellable: true
        },
        async (_progress, token) => {
          const cancelListener = token.onCancellationRequested(() =>
            controller.abort()
          );
          if (token.isCancellationRequested) {
            controller.abort();
          }
          try {
            for (const cached of this.logCache.values()) {
              if (controller.signal.aborted || this.disposed) {
                cancelled = true;
                return;
              }
              const entries = await fetchRangeEntries(cached, range, {
                signal: controller.signal,
                verbose: false
              });
              if (controller.signal.aborted || this.disposed) {
                cancelled = true;
                return;
              }
              loadedMap.set(cached, entries);
            }
          } finally {
            cancelListener.dispose();
          }
        }
      );
    } catch (error) {
      if (error instanceof SvnCancellationError || controller.signal.aborted) {
        cancelled = true;
      } else if (!this.disposed) {
        window.showErrorMessage(
          `Failed to load SVN history: ${getDisplayErrorMessage(error)}`
        );
        return false;
      }
    } finally {
      if (this.activeRangeLoad === controller) {
        this.activeRangeLoad = undefined;
      }
    }

    if (cancelled || this.disposed) {
      return false;
    }

    for (const [cached, entries] of loadedMap) {
      cached.rangeCache = { range, entries };
    }

    const nextKeyword =
      options && "keyword" in options ? options.keyword : this.filter?.keyword;
    this.filter = {
      keyword: nextKeyword || undefined,
      range
    };
    this.rangeAutoApplied = options?.autoApplied ?? false;
    this.updateViewState();
    this._onDidChangeTreeData.fire(undefined);
    await this.revealSingleRepository();
    return true;
  }

  public async applyKeywordFilter(keyword: string): Promise<void> {
    if (this.disposed) {
      return;
    }
    const trimmed = keyword.trim();
    if (!trimmed) {
      if (this.rangeAutoApplied) {
        this.resetFilterAndRange();
      } else {
        this.filter = { range: this.filter?.range };
        this.updateViewState();
        this._onDidChangeTreeData.fire(undefined);
      }
      return;
    }

    if (!this.filter?.range) {
      const defaultRange = createDefaultSearchRange();
      await this.applyRangeFilter(defaultRange, {
        keyword: trimmed,
        autoApplied: true
      });
      return;
    }

    this.filter = {
      ...this.filter,
      keyword: trimmed
    };
    this.updateViewState();
    this._onDidChangeTreeData.fire(undefined);
    await this.revealSingleRepository();
  }

  public resetFilterAndRange(): void {
    this.activeRangeLoad?.abort();
    this.activeRangeLoad = undefined;
    this.filter = {};
    this.rangeAutoApplied = false;
    for (const cached of this.logCache.values()) {
      cached.rangeCache = undefined;
    }
    this.updateViewState();
    this._onDidChangeTreeData.fire(undefined);
  }

  public async filterCmd(): Promise<void> {
    if (this.disposed) {
      return;
    }
    if (this.logCache.size === 0) {
      window.showInformationMessage(
        "No repositories available in SVN History."
      );
      return;
    }

    let loadedCount = 0;
    if (this.filter?.range) {
      for (const cached of this.logCache.values()) {
        loadedCount += cached.rangeCache?.entries.length ?? 0;
      }
    }

    const keyword = await promptHistoryKeyword({
      currentKeyword: this.filter?.keyword,
      rangeLabel: this.filter?.range?.label,
      loadedCount
    });
    if (keyword === undefined) {
      return;
    }
    await this.applyKeywordFilter(keyword);
  }

  public async selectRangeCmd(): Promise<void> {
    if (this.disposed) {
      return;
    }
    if (this.logCache.size === 0) {
      window.showInformationMessage(
        "No repositories available in SVN History."
      );
      return;
    }

    const selection = await promptHistoryRange({
      currentRange: this.filter?.range,
      title: "SVN History Range"
    });
    if (!selection) {
      return;
    }
    if (selection.action === "reset") {
      this.resetFilterAndRange();
      return;
    }
    await this.applyRangeFilter(selection.range, { autoApplied: false });
  }

  public async loadAllCmd(): Promise<void> {
    if (this.disposed || this.logCache.size === 0) {
      return;
    }
    await this.applyRangeFilter(createAllHistoryRange(), {
      autoApplied: false
    });
  }

  public async clearFilterCmd(): Promise<void> {
    if (this.disposed) {
      return;
    }
    const choice = await promptClearHistoryFilter(this.filter ?? {});
    if (!choice) {
      return;
    }
    if (choice === "keyword") {
      if (this.rangeAutoApplied) {
        this.resetFilterAndRange();
      } else {
        this.filter = { range: this.filter?.range };
        this.updateViewState();
        this._onDidChangeTreeData.fire(undefined);
      }
      return;
    }
    this.resetFilterAndRange();
  }

  private createInputBox(): InputBox {
    const inputBox = window.createInputBox();
    this.inputBoxes.add(inputBox);
    inputBox.onDidHide(() => {
      this.inputBoxes.delete(inputBox);
      inputBox.dispose();
    });
    return inputBox;
  }

  private closeInputBox(inputBox: InputBox): void {
    this.inputBoxes.delete(inputBox);
    inputBox.dispose();
  }

  public removeRepo(element: ILogTreeItem) {
    this.logCache.delete((element.data as SvnPath).toString());
    this.refresh();
  }

  private async addRepolike(repoLike: string, rev: string) {
    if (this.disposed) {
      return;
    }
    // TODO save user's custom repositories
    const item: ICachedLog = {
      entries: [],
      isComplete: false,
      svnTarget: {} as Uri, // later
      repo: {} as IRemoteRepository, // later
      persisted: {
        commitFrom: rev,
        userAdded: true
      },
      order: this.logCache.size
    };
    if (this.logCache.has(repoLike)) {
      window.showWarningMessage("This path is already added");
      return;
    }
    const repo = this.sourceControlManager.getRepository(repoLike);
    if (repo === null) {
      try {
        let uri: Uri;
        if (repoLike.startsWith("^")) {
          const wsrepo = this.sourceControlManager.getRepository(
            unwrap(workspace.workspaceFolders)[0].uri
          );
          if (!wsrepo) {
            throw new Error("No repository in workspace root");
          }
          const info = await wsrepo.getInfo(repoLike);
          if (this.disposed) {
            return;
          }
          uri = Uri.parse(info.url);
        } else {
          uri = Uri.parse(repoLike);
        }
        if (rev !== "HEAD" && isNaN(parseInt(rev, 10))) {
          throw new Error("erroneous revision");
        }
        const remRepo =
          await this.sourceControlManager.getRemoteRepository(uri);
        item.repo = remRepo;
        item.svnTarget = uri;
      } catch (e) {
        if (this.disposed) {
          return;
        }
        window.showWarningMessage(
          "Failed to add repo: " + (e instanceof Error ? e.message : "")
        );
        return;
      }
    } else {
      try {
        const svninfo = await repo.getInfo(repoLike, rev);
        item.repo = repo;
        item.svnTarget = Uri.parse(svninfo.url);
        item.persisted.baseRevision = parseInt(svninfo.revision, 10);
      } catch (_error) {
        if (this.disposed) {
          return;
        }
        window.showErrorMessage("Failed to resolve svn path");
        return;
      }
    }

    if (this.disposed) {
      return;
    }

    const repoName = item.svnTarget.toString(true);
    if (this.logCache.has(repoName)) {
      window.showWarningMessage("Repository with this name already exists");
      return;
    }
    this.logCache.set(repoName, item);
    this._onDidChangeTreeData.fire(undefined);
  }

  public addRepolikeGui() {
    if (this.disposed) {
      return;
    }
    const box = this.createInputBox();
    box.prompt = "Enter SVN URL or local path";
    box.onDidAccept(async () => {
      let repoLike = box.value;
      if (
        !path.isAbsolute(repoLike) &&
        workspace.workspaceFolders &&
        !repoLike.startsWith("^") &&
        !/^[a-z]+?:\/\//.test(repoLike)
      ) {
        for (const wsf of workspace.workspaceFolders) {
          const joined = path.join(wsf.uri.fsPath, repoLike);
          if (await exists(joined)) {
            repoLike = joined;
            break;
          }
        }
      }
      this.closeInputBox(box);
      if (this.disposed) {
        return;
      }
      const box2 = this.createInputBox();
      box2.prompt = "Enter starting revision (optional)";
      box2.onDidAccept(async () => {
        const rev = box2.value;
        this.closeInputBox(box2);
        if (this.disposed) {
          return;
        }
        return this.addRepolike(repoLike, rev || "HEAD");
      }, undefined);
      box2.show();
    });
    box.show();
  }

  public async openFileRemoteCmd(element: ILogTreeItem) {
    const commit = element.data as ISvnLogEntryPath;
    const item = this.getCached(element);
    const ri = item.repo.getPathNormalizer().parse(commit._);
    if ((await checkIfFile(ri, false)) === false) {
      return;
    }
    const parent = (element.parent as ILogTreeItem).data as ISvnLogEntry;
    return openFileRemote(item.repo, ri.remoteFullPath, parent.revision);
  }

  public async openFileLocal(element: ILogTreeItem) {
    const commit = element.data as ISvnLogEntryPath;
    const item = this.getCached(element);
    const ri = item.repo.getPathNormalizer().parse(commit._);
    if (!(await checkIfFile(ri, true))) {
      return;
    }
    return commands.executeCommand("vscode.open", unwrap(ri.localFullPath));
  }

  public async openDiffCmd(element: ILogTreeItem) {
    const commit = element.data as ISvnLogEntryPath;
    const item = this.getCached(element);
    const parent = (element.parent as ILogTreeItem).data as ISvnLogEntry;
    const remotePath = item.repo
      .getPathNormalizer()
      .parse(commit._).remoteFullPath;
    let prevRev: ISvnLogEntry;

    const revs = await item.repo.log(
      parent.revision,
      "1",
      2,
      remotePath.toString(true)
    );

    if (revs.length === 2) {
      prevRev = revs[1];
    } else {
      window.showWarningMessage("Cannot find previous commit");
      return;
    }

    return openDiff(item.repo, remotePath, prevRev.revision, parent.revision);
  }

  public async refresh(element?: ILogTreeItem, fetchMoreClick?: boolean) {
    if (element === undefined && fetchMoreClick) {
      if (this.isSingleAutoRepository()) {
        const cached = this.getCached(undefined);
        await fetchMore(cached);
      }
      this.updateViewState();
      this._onDidChangeTreeData.fire(undefined);
      return;
    }
    if (element === undefined) {
      for (const [k, v] of this.logCache) {
        // Remove auto-added repositories
        if (!v.persisted.userAdded) {
          this.logCache.delete(k);
        } else {
          v.rangeCache = undefined;
        }
      }
      for (const repo of this.sourceControlManager.repositories) {
        this.cacheRepository(repo);
      }
      if (this.filter?.range) {
        await this.applyRangeFilter(this.filter.range, {
          autoApplied: this.rangeAutoApplied
        });
        return;
      }
    } else if (element.kind === LogTreeItemKind.Repo) {
      const cached = this.getCached(element);
      if (this.filter?.range && !fetchMoreClick) {
        cached.rangeCache = undefined;
      } else if (fetchMoreClick) {
        await fetchMore(cached);
      } else {
        cached.entries = [];
        cached.isComplete = false;
      }
    }
    this.updateViewState();
    this._onDidChangeTreeData.fire(element);
  }

  private refreshRepository(repository: Repository): void {
    let previous: ICachedLog | undefined;
    for (const [key, cached] of this.logCache) {
      if (!cached.persisted.userAdded && cached.repo === repository) {
        previous = cached;
        this.logCache.delete(key);
      }
    }
    this.cacheRepository(repository, previous);
    this._onDidChangeTreeData.fire(undefined);
  }

  private removeCachedRepository(repository: Repository): void {
    let changed = false;
    for (const [key, cached] of this.logCache) {
      if (!cached.persisted.userAdded && cached.repo === repository) {
        const replacement = this.sourceControlManager.repositories.find(
          candidate => candidate.branchRoot.toString(true) === key
        );
        if (replacement) {
          cached.repo = replacement;
          cached.svnTarget = replacement.branchRoot;
          cached.persisted.baseRevision = parseInt(
            replacement.repository.info.revision,
            10
          );
          changed = true;
          continue;
        }
        this.logCache.delete(key);
        changed = true;
      }
    }
    if (changed) {
      this._onDidChangeTreeData.fire(undefined);
    }
  }

  private cacheRepository(
    repository: Repository,
    previous?: ICachedLog,
    preserveEntries = false
  ): void {
    const remoteRoot = repository.branchRoot;
    const repositoryUrl = remoteRoot.toString(true);
    const current = this.logCache.get(repositoryUrl);
    if (current?.persisted.userAdded) {
      return;
    }
    const cached = previous ?? (preserveEntries ? current : undefined);
    this.logCache.set(repositoryUrl, {
      entries: preserveEntries ? (cached?.entries ?? []) : [],
      isComplete: preserveEntries ? (cached?.isComplete ?? false) : false,
      repo: repository,
      svnTarget: remoteRoot,
      persisted: {
        commitFrom: cached?.persisted.commitFrom ?? "HEAD",
        baseRevision: parseInt(repository.repository.info.revision, 10)
      },
      order: cached?.order ?? this.logCache.size
    });
  }

  public getParent(element: ILogTreeItem): ILogTreeItem | undefined {
    return element.parent;
  }

  public async getTreeItem(element: ILogTreeItem): Promise<TreeItem> {
    let ti: TreeItem;
    if (element.kind === LogTreeItemKind.Repo) {
      const svnTarget = element.data as SvnPath;
      const cached = this.getCached(element);
      ti = new TreeItem(
        svnTarget.toString(),
        isHistoryFilterActive(this.filter)
          ? TreeItemCollapsibleState.Expanded
          : TreeItemCollapsibleState.Collapsed
      );
      if (cached.persisted.userAdded) {
        ti.label = "∘ " + ti.label;
        ti.contextValue = "userrepo";
      } else {
        ti.contextValue = "repo";
      }
      if (cached.repo instanceof Repository) {
        ti.iconPath = new ThemeIcon("folder-opened");
      } else {
        ti.iconPath = new ThemeIcon("repo");
      }
      const from = cached.persisted.commitFrom || "HEAD";
      ti.tooltip = `${svnTarget} since ${from}`;
    } else if (element.kind === LogTreeItemKind.Commit) {
      const commit = element.data as ISvnLogEntry;
      ti = new TreeItem(
        getCommitLabel(commit),
        TreeItemCollapsibleState.Collapsed
      );
      ti.description = getCommitDescription(commit);
      ti.tooltip = getCommitToolTip(commit);
      ti.iconPath = getCommitIcon(commit.author);
      ti.contextValue = "commit";
    } else if (element.kind === LogTreeItemKind.CommitDetail) {
      // TODO optional tree-view instead of flat
      const pathElem = element.data as ISvnLogEntryPath;
      const basename = path.basename(pathElem._);
      ti = new TreeItem(basename, TreeItemCollapsibleState.None);
      ti.description = path.dirname(pathElem._);
      const cached = this.getCached(element);
      const nm = cached.repo.getPathNormalizer();
      ti.tooltip = nm.parse(pathElem._).relativeFromBranch;
      ti.iconPath = getActionIcon(pathElem.action);
      ti.contextValue = "diffable";
      ti.command = {
        command: "svn.repolog.openDiff",
        title: "Open diff",
        arguments: [element]
      };
    } else if (element.kind === LogTreeItemKind.TItem) {
      ti = element.data as TreeItem;
    } else {
      throw new Error("Unknown tree elem");
    }

    return ti;
  }

  private async getRepoChildren(
    cached: ICachedLog,
    parent?: ILogTreeItem
  ): Promise<ILogTreeItem[]> {
    const limit = getLimit();
    if (this.filter?.range) {
      if (!cached.rangeCache) {
        const entries = await fetchRangeEntries(cached, this.filter.range, {
          verbose: false
        });
        cached.rangeCache = { range: this.filter.range, entries };
        this.updateViewState();
      }
      const matched = cached.rangeCache.entries.filter(entry =>
        matchesHistoryFilter(entry, this.filter)
      );
      const result = transform(matched, LogTreeItemKind.Commit, parent);
      insertBaseMarker(cached, matched, result);
      if (matched.length === 0) {
        const emptyItem = new TreeItem(
          `No matching commits in ${this.filter.range.label}`
        );
        emptyItem.iconPath = new ThemeIcon("info");
        result.push({
          kind: LogTreeItemKind.TItem,
          data: emptyItem,
          parent
        });
      }
      const changeRangeItem = new TreeItem(
        `Change / Expand Range (${this.filter.range.label})...`
      );
      changeRangeItem.tooltip =
        "Choose a wider date/revision range or load all history";
      changeRangeItem.command = {
        command: "svn.repolog.selectRange",
        title: "Select history range"
      };
      changeRangeItem.iconPath = new ThemeIcon("calendar");
      result.push({
        kind: LogTreeItemKind.TItem,
        data: changeRangeItem,
        parent
      });
      return result;
    }

    const logentries = cached.entries;
    if (logentries.length === 0) {
      await fetchMore(cached);
    }
    const result = transform(logentries, LogTreeItemKind.Commit, parent);
    insertBaseMarker(cached, logentries, result);
    if (!cached.isComplete) {
      const ti = new TreeItem(`Load another ${limit} revisions`);
      ti.tooltip = "Paging size may be adjusted using log.length setting";
      ti.command = {
        command: "svn.repolog.refresh",
        arguments: [parent, true],
        title: "refresh element"
      };
      ti.iconPath = new ThemeIcon("unfold");
      result.push({ kind: LogTreeItemKind.TItem, data: ti, parent });

      const rangeItem = new TreeItem("Load by Date / Revision Range...");
      rangeItem.tooltip =
        "Load commits within a closed date or revision interval";
      rangeItem.command = {
        command: "svn.repolog.selectRange",
        title: "Select history range"
      };
      rangeItem.iconPath = new ThemeIcon("calendar");
      result.push({
        kind: LogTreeItemKind.TItem,
        data: rangeItem,
        parent
      });

      const loadAllItem = new TreeItem("Load All History");
      loadAllItem.tooltip =
        "Load all commits down to r1 (can be cancelled at any time)";
      loadAllItem.command = {
        command: "svn.repolog.loadAll",
        title: "Load all history"
      };
      loadAllItem.iconPath = new ThemeIcon("cloud-download");
      result.push({
        kind: LogTreeItemKind.TItem,
        data: loadAllItem,
        parent
      });
    }
    return result;
  }

  public async getChildren(
    element: ILogTreeItem | undefined
  ): Promise<ILogTreeItem[]> {
    if (element === undefined) {
      if (this.isSingleAutoRepository()) {
        return this.getRepoChildren(this.getCached(undefined), undefined);
      }
      return transform(
        Array.from(this.logCache.entries())
          .sort(([_lk, lv], [_rk, rv]): number => {
            if (lv.persisted.userAdded !== rv.persisted.userAdded) {
              return lv.persisted.userAdded ? 1 : -1;
            }
            return lv.order - rv.order;
          })
          .map(([k, _v]) => new SvnPath(k)),
        LogTreeItemKind.Repo
      );
    } else if (element.kind === LogTreeItemKind.Repo) {
      return this.getRepoChildren(this.getCached(element), element);
    } else if (element.kind === LogTreeItemKind.Commit) {
      const commit = element.data as ISvnLogEntry;
      const cached = this.getCached(element);
      const paths = await ensureCommitPaths(cached, commit);
      return transform(paths, LogTreeItemKind.CommitDetail, element);
    }
    return [];
  }
}
