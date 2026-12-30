import { disposeResources, registerResources } from "../lifecycle";
import * as path from "path";
import {
  commands,
  Disposable,
  Event,
  EventEmitter,
  InputBox,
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
import { unwrap } from "../util";
import {
  appendBrowseFooterItems,
  appendRangeFooterItems,
  checkIfFile,
  copyCommitToClipboard,
  ensureCommitPaths,
  fetchMore,
  findCachedCommit,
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
import { IHistoryRange, matchesHistoryFilter } from "./historyFilter";
import { HistoryFilterController } from "./historyFilterController";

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
  private _filterController?: HistoryFilterController;
  private disposed = false;

  private get filterController(): HistoryFilterController {
    if (!this._filterController) {
      this._filterController = new HistoryFilterController({
        contextKey: "svn.repolog.filtered",
        searchTitle: "Search SVN History",
        rangeTitle: "SVN History Range",
        progressPrefix: "SVN History",
        emptyTargetsMessage: "No repositories available in SVN History.",
        getTargets: () => Array.from(this.logCache.values()),
        isDisposed: () => this.disposed,
        onDidChange: () => this._onDidChangeTreeData.fire(undefined),
        onAfterApply: () => this.revealSingleRepository()
      });
      if (this.treeView) {
        this._filterController.attachTreeView(this.treeView);
      }
    }
    return this._filterController;
  }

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
        this.filterController.attachTreeView(view);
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
          async (item: ILogTreeItem | string, repoKey?: string) =>
            copyCommitToClipboard("msg", item, revision =>
              findCachedCommit(
                repoKey ? this.logCache.get(repoKey) : undefined,
                revision
              )
            )
        ),
      () =>
        commands.registerCommand(
          "svn.repolog.copyrevision",
          async (item: ILogTreeItem | string) =>
            copyCommitToClipboard("revision", item)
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
          this._filterController?.updateViewState();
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
    this._filterController?.dispose();
    this._filterController = undefined;
    this.treeView = undefined;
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
    return this.filterController.applyRangeFilter(range, options);
  }

  public async applyKeywordFilter(keyword: string): Promise<void> {
    return this.filterController.applyKeywordFilter(keyword);
  }

  public resetFilterAndRange(): void {
    this.filterController.resetFilterAndRange();
  }

  public async filterCmd(): Promise<void> {
    return this.filterController.promptFilter();
  }

  public async selectRangeCmd(): Promise<void> {
    return this.filterController.promptRange();
  }

  public async loadAllCmd(): Promise<void> {
    return this.filterController.loadAll();
  }

  public async clearFilterCmd(): Promise<void> {
    return this.filterController.promptClear();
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
    this._filterController?.updateViewState();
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
      this._filterController?.updateViewState();
      this._onDidChangeTreeData.fire(undefined);
      return;
    }
    const activeRange = this._filterController?.filter.range;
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
      if (activeRange && this._filterController) {
        await this._filterController.applyRangeFilter(activeRange, {
          autoApplied: this._filterController.rangeAutoApplied
        });
        return;
      }
    } else if (element.kind === LogTreeItemKind.Repo) {
      const cached = this.getCached(element);
      if (activeRange && !fetchMoreClick) {
        cached.rangeCache = undefined;
      } else if (fetchMoreClick) {
        await fetchMore(cached);
      } else {
        cached.entries = [];
        cached.isComplete = false;
      }
    }
    this._filterController?.updateViewState();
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
    this._filterController?.updateViewState();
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
      this._filterController?.updateViewState();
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
        this._filterController?.isActive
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
      const cached = this.getCached(element);
      ti = new TreeItem(
        getCommitLabel(commit),
        TreeItemCollapsibleState.Collapsed
      );
      ti.description = getCommitDescription(commit);
      ti.tooltip = getCommitToolTip(commit, {
        copyRevisionCommand: "svn.repolog.copyrevision",
        copyMessageCommand: "svn.repolog.copymsg",
        copyMessageArgs: [commit.revision, cached.svnTarget.toString(true)]
      });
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
    const filter = this._filterController?.filter;
    if (filter?.range && this._filterController) {
      const loaded = await this._filterController.ensureRangeEntries(cached);
      if (!loaded) {
        return [];
      }
      const matched = loaded.filter(entry =>
        matchesHistoryFilter(entry, filter)
      );
      const result = transform(matched, LogTreeItemKind.Commit, parent);
      insertBaseMarker(cached, matched, result);
      appendRangeFooterItems(
        result,
        filter.range.label,
        matched.length,
        "svn.repolog.selectRange",
        parent
      );
      return result;
    }

    const logentries = cached.entries;
    if (logentries.length === 0) {
      await fetchMore(cached);
    }
    const result = transform(logentries, LogTreeItemKind.Commit, parent);
    insertBaseMarker(cached, logentries, result);
    if (!cached.isComplete) {
      appendBrowseFooterItems(
        result,
        limit,
        [parent, true],
        {
          refresh: "svn.repolog.refresh",
          selectRange: "svn.repolog.selectRange",
          loadAll: "svn.repolog.loadAll"
        },
        parent
      );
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
