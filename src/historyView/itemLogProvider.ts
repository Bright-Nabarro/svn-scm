import { registerResources } from "../lifecycle";
import * as path from "path";
import {
  commands,
  Disposable,
  Event,
  EventEmitter,
  TabInputText,
  TabInputTextDiff,
  TextEditor,
  ThemeIcon,
  TreeDataProvider,
  TreeItem,
  TreeItemCollapsibleState,
  TreeView,
  Uri,
  window
} from "vscode";
import { ISvnLogEntry, Operation } from "../common/types";
import { Repository } from "../repository";
import { SourceControlManager } from "../source_control_manager";
import { resolveHistoricalLocalUri } from "../temp_svn_fs";
import { dispose, pathEquals } from "../util";
import {
  appendBrowseFooterItems,
  appendRangeFooterItems,
  copyCommitToClipboard,
  fetchMore,
  findCachedCommit,
  getCommitIcon,
  getCommitLabel,
  getCommitToolTip,
  getLimit,
  ICachedLog,
  ILogTreeItem,
  insertBaseMarker,
  LogTreeItemKind,
  openDiff,
  openFileRemote,
  transform,
  getCommitDescription
} from "./common";
import { IHistoryRange, matchesHistoryFilter } from "./historyFilter";
import { HistoryFilterController } from "./historyFilterController";

export class ItemLogProvider
  implements TreeDataProvider<ILogTreeItem>, Disposable
{
  private _onDidChangeTreeData: EventEmitter<ILogTreeItem | undefined> =
    new EventEmitter<ILogTreeItem | undefined>();
  public readonly onDidChangeTreeData: Event<ILogTreeItem | undefined> =
    this._onDidChangeTreeData.event;

  private currentItem?: ICachedLog;
  private currentSourceUri?: Uri;
  private refreshGeneration = 0;
  private treeView?: TreeView<ILogTreeItem>;
  private _filterController?: HistoryFilterController;
  private _dispose: Disposable[] = [];
  private statusWaitCancellations?: Set<() => void>;
  private disposed = false;

  private get filterController(): HistoryFilterController {
    if (!this._filterController) {
      this._filterController = new HistoryFilterController({
        contextKey: "svn.itemlog.filtered",
        searchTitle: "Search File History",
        rangeTitle: "File History Range",
        progressPrefix: "File History",
        emptyTargetsMessage: "No active SVN file in File History.",
        getTargets: () => (this.currentItem ? [this.currentItem] : []),
        isDisposed: () => this.disposed,
        onDidChange: () => this._onDidChangeTreeData.fire(undefined)
      });
      if (this.treeView) {
        this._filterController.attachTreeView(this.treeView);
      }
    }
    return this._filterController;
  }

  constructor(private sourceControlManager: SourceControlManager) {
    registerResources(
      this._dispose,
      () => window.onDidChangeActiveTextEditor(this.editorChanged, this),
      () =>
        this.sourceControlManager.onDidCloseRepository(repository => {
          if (this.currentItem?.repo === repository) {
            this.currentItem = undefined;
            this.currentSourceUri = undefined;
            this._filterController?.clearState(false);
            this._filterController?.updateViewState();
            this._onDidChangeTreeData.fire(undefined);
          }
        }),
      () => {
        const view = window.createTreeView("itemlog", {
          treeDataProvider: this
        });
        this.treeView = view;
        this.filterController.attachTreeView(view);
        return view;
      },
      () =>
        commands.registerCommand("svn.itemlog.filter", this.filterCmd, this),
      () =>
        commands.registerCommand(
          "svn.itemlog.selectRange",
          this.selectRangeCmd,
          this
        ),
      () =>
        commands.registerCommand("svn.itemlog.loadAll", this.loadAllCmd, this),
      () =>
        commands.registerCommand(
          "svn.itemlog.clearFilter",
          this.clearFilterCmd,
          this
        ),
      () =>
        commands.registerCommand(
          "svn.itemlog.copymsg",
          async (item: ILogTreeItem | string) =>
            copyCommitToClipboard("msg", item, revision =>
              findCachedCommit(this.currentItem, revision)
            )
        ),
      () =>
        commands.registerCommand(
          "svn.itemlog.copyrevision",
          async (item: ILogTreeItem | string) =>
            copyCommitToClipboard("revision", item)
        ),
      () =>
        commands.registerCommand(
          "svn.itemlog.openFileRemote",
          this.openFileRemoteCmd,
          this
        ),
      () =>
        commands.registerCommand(
          "svn.itemlog.openDiff",
          this.openDiffCmd,
          this
        ),
      () =>
        commands.registerCommand(
          "svn.itemlog.openDiffBase",
          this.openDiffBaseCmd,
          this
        ),
      () => commands.registerCommand("svn.itemlog.refresh", this.refresh, this)
    );
    this.refresh();
  }

  public dispose() {
    this.disposed = true;
    this._filterController?.dispose();
    this._filterController = undefined;
    this.treeView = undefined;
    this.statusWaitCancellations?.forEach(cancel => cancel());
    this.statusWaitCancellations?.clear();
    dispose(this._dispose);
    this._onDidChangeTreeData?.dispose();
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

  private isCurrentEditor(uri: Uri): boolean {
    const active = window.activeTextEditor?.document.uri;
    return (
      active?.scheme === "file" &&
      uri.scheme === "file" &&
      pathEquals(active.fsPath, uri.fsPath)
    );
  }

  private resolveLocalUri(uri: Uri): Uri | undefined {
    if (uri.scheme === "file") {
      return uri;
    }
    return resolveHistoricalLocalUri(uri);
  }

  private resolveEditorLocalUri(te?: TextEditor): Uri | undefined {
    if (te) {
      return this.resolveLocalUri(te.document.uri);
    }
    const activeTab = window.tabGroups?.activeTabGroup?.activeTab;
    if (!activeTab) {
      return undefined;
    }
    const input = activeTab.input;
    if (input instanceof TabInputText) {
      return this.resolveLocalUri(input.uri);
    }
    if (input instanceof TabInputTextDiff) {
      return (
        this.resolveLocalUri(input.modified) ??
        this.resolveLocalUri(input.original)
      );
    }
    return undefined;
  }

  private isCurrentTarget(uri: Uri, generation: number): boolean {
    if (this.refreshGeneration !== generation) {
      return false;
    }
    if (this.isCurrentEditor(uri)) {
      return true;
    }
    const activeLocal = this.resolveEditorLocalUri(window.activeTextEditor);
    return (
      activeLocal !== undefined && pathEquals(activeLocal.fsPath, uri.fsPath)
    );
  }

  private async waitForStatusOperations(repo: Repository): Promise<boolean> {
    while (
      repo.operations.isRunning(Operation.Status) ||
      repo.operations.isRunning(Operation.StatusRemote)
    ) {
      const completed = await new Promise<boolean>(resolve => {
        const cancellations = (this.statusWaitCancellations ??= new Set());
        let settled = false;
        const finish = (value: boolean) => {
          if (settled) {
            return;
          }
          settled = true;
          subscription.dispose();
          cancellations.delete(cancel);
          resolve(value);
        };
        const cancel = () => finish(false);

        cancellations.add(cancel);
        const subscription = repo.onDidRunOperation(operation => {
          if (
            (operation === Operation.Status ||
              operation === Operation.StatusRemote) &&
            !repo.operations.isRunning(Operation.Status) &&
            !repo.operations.isRunning(Operation.StatusRemote)
          ) {
            finish(true);
          }
        });
      });

      if (!completed || this.disposed) {
        return false;
      }
    }

    return !this.disposed;
  }

  public async openFileRemoteCmd(element: ILogTreeItem) {
    if (!this.currentItem) {
      return;
    }
    const commit = element.data as ISvnLogEntry;
    return openFileRemote(
      this.currentItem.repo,
      this.currentItem.svnTarget,
      commit.revision
    );
  }

  public async openDiffBaseCmd(element: ILogTreeItem) {
    if (!this.currentItem) {
      return;
    }
    const commit = element.data as ISvnLogEntry;
    return openDiff(
      this.currentItem.repo,
      this.currentItem.svnTarget,
      commit.revision,
      "BASE"
    );
  }

  public async openDiffCmd(element: ILogTreeItem) {
    const item = this.currentItem;
    if (!item) {
      return;
    }
    const commit = element.data as ISvnLogEntry;
    const activeRange = this._filterController?.filter.range;
    const sourceEntries =
      activeRange && item.rangeCache ? item.rangeCache.entries : item.entries;
    const pos = sourceEntries.findIndex(e => e.revision === commit.revision);

    let prevRev: string | undefined;
    if (pos !== -1 && pos < sourceEntries.length - 1) {
      prevRev = sourceEntries[pos + 1].revision;
    } else if (activeRange) {
      const revs = await item.repo.log(
        commit.revision,
        "1",
        2,
        item.svnTarget.toString(true),
        { verbose: false }
      );
      if (revs.length === 2) {
        prevRev = revs[1].revision;
      }
    }

    if (!prevRev) {
      window.showWarningMessage("Cannot diff last commit");
      return;
    }
    return openDiff(item.repo, item.svnTarget, prevRev, commit.revision);
  }

  public async editorChanged(te?: TextEditor) {
    const targetUri = this.resolveEditorLocalUri(te);
    if (
      targetUri &&
      this.currentItem &&
      this.currentSourceUri &&
      pathEquals(targetUri.fsPath, this.currentSourceUri.fsPath) &&
      this.sourceControlManager.getRepository(targetUri) ===
        this.currentItem.repo
    ) {
      return;
    }
    return this.refresh(undefined, te);
  }

  public async refresh(
    element?: ILogTreeItem,
    te?: TextEditor,
    loadMore?: boolean
  ) {
    // TODO maybe make autorefresh optionable?
    if (loadMore) {
      if (!this.currentItem) {
        return;
      }
      await fetchMore(this.currentItem, { verbose: false });
      this._onDidChangeTreeData.fire(element);
      return;
    }

    const generation = (this.refreshGeneration ?? 0) + 1;
    this.refreshGeneration = generation;

    if (te === undefined) {
      te = window.activeTextEditor;
    }
    const uri = this.resolveEditorLocalUri(te);
    if (!uri) {
      this.currentItem = undefined;
      this.currentSourceUri = undefined;
      this._filterController?.clearState(false);
      this._filterController?.updateViewState();
      this._onDidChangeTreeData.fire(element);
      return;
    }

    const previousTarget = this.currentItem?.svnTarget?.toString(true);
    const previousFilter = this._filterController?.filter;
    const previousAutoApplied = this._filterController?.rangeAutoApplied;
    const repo = this.sourceControlManager.getRepository(uri);
    if (repo !== null) {
      await repo.initialStatusSettled;

      if (!this.isCurrentTarget(uri, generation)) {
        return;
      }

      if (!(await this.waitForStatusOperations(repo))) {
        return;
      }

      if (!this.isCurrentTarget(uri, generation)) {
        return;
      }

      const isUnversioned = repo.unversioned.resourceStates.some(resource =>
        pathEquals(resource.resourceUri.fsPath, uri.fsPath)
      );

      if (isUnversioned) {
        this.currentItem = undefined;
        this.currentSourceUri = undefined;
        this._filterController?.clearState(false);
      } else {
        try {
          const info = await repo.getInfo(uri.fsPath);
          if (!this.isCurrentTarget(uri, generation)) {
            return;
          }
          const nextTarget = Uri.parse(info.url);
          const sameFile =
            previousTarget !== undefined &&
            previousTarget === nextTarget.toString(true);

          this.currentItem = {
            isComplete: false,
            entries: [],
            repo,
            svnTarget: nextTarget,
            persisted: {
              commitFrom: "HEAD",
              baseRevision: parseInt(info.revision, 10)
            },
            order: 0
          };
          this.currentSourceUri = uri;

          if (sameFile && previousFilter?.range) {
            await this.filterController.applyRangeFilter(previousFilter.range, {
              keyword: previousFilter.keyword,
              autoApplied: previousAutoApplied
            });
            return;
          }
          this._filterController?.clearState(false);
        } catch (_error) {
          // doesn't belong to this repo
          this.currentItem = undefined;
          this.currentSourceUri = undefined;
          this._filterController?.clearState(false);
        }
      }
    } else {
      this.currentItem = undefined;
      this.currentSourceUri = undefined;
      this._filterController?.clearState(false);
    }
    this._filterController?.updateViewState();
    this._onDidChangeTreeData.fire(element);
  }

  public async getTreeItem(element: ILogTreeItem): Promise<TreeItem> {
    let ti: TreeItem;
    if (element.kind === LogTreeItemKind.Commit) {
      const commit = element.data as ISvnLogEntry;
      ti = new TreeItem(getCommitLabel(commit), TreeItemCollapsibleState.None);
      ti.description = getCommitDescription(commit);
      ti.iconPath = getCommitIcon(commit.author);
      ti.tooltip = getCommitToolTip(commit, {
        copyRevisionCommand: "svn.itemlog.copyrevision",
        copyMessageCommand: "svn.itemlog.copymsg",
        copyMessageArgs: [commit.revision]
      });
      ti.contextValue = "diffable";
      ti.command = {
        command: "svn.itemlog.openDiff",
        title: "Open diff",
        arguments: [element]
      };
    } else if (element.kind === LogTreeItemKind.TItem) {
      ti = element.data as TreeItem;
    } else {
      throw new Error("Shouldn't happen");
    }
    return ti;
  }

  public async getChildren(
    element: ILogTreeItem | undefined
  ): Promise<ILogTreeItem[]> {
    if (this.currentItem === undefined) {
      return [];
    }
    if (element === undefined) {
      const fname = path.basename(this.currentItem.svnTarget.fsPath);
      const ti = new TreeItem(fname, TreeItemCollapsibleState.Expanded);
      ti.tooltip = path.dirname(this.currentItem.svnTarget.fsPath);
      ti.description = path.dirname(this.currentItem.svnTarget.fsPath);
      ti.iconPath = new ThemeIcon("history");
      const item = {
        kind: LogTreeItemKind.TItem,
        data: ti
      };
      return [item];
    } else {
      const filter = this._filterController?.filter;
      if (filter?.range && this._filterController) {
        const loaded = await this._filterController.ensureRangeEntries(
          this.currentItem
        );
        if (!loaded) {
          return [];
        }
        const matched = loaded.filter(entry =>
          matchesHistoryFilter(entry, filter)
        );
        const result = transform(matched, LogTreeItemKind.Commit);
        insertBaseMarker(this.currentItem, matched, result);
        appendRangeFooterItems(
          result,
          filter.range.label,
          matched.length,
          "svn.itemlog.selectRange"
        );
        return result;
      }

      const entries = this.currentItem.entries;
      if (entries.length === 0) {
        await fetchMore(this.currentItem, { verbose: false });
      }
      const result = transform(entries, LogTreeItemKind.Commit);
      insertBaseMarker(this.currentItem, entries, result);
      if (!this.currentItem.isComplete) {
        appendBrowseFooterItems(
          result,
          getLimit(),
          [element, undefined, true],
          {
            refresh: "svn.itemlog.refresh",
            selectRange: "svn.itemlog.selectRange",
            loadAll: "svn.itemlog.loadAll"
          }
        );
      }
      return result;
    }
  }
}
