import {
  commands,
  Disposable,
  ProgressLocation,
  TreeView,
  window
} from "vscode";
import { ISvnLogEntry } from "../common/types";
import { getDisplayErrorMessage } from "../svnError";
import { SvnCancellationError } from "../svnProcess";
import { fetchRangeEntries, ICachedLog, ILogTreeItem } from "./common";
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

export interface IHistoryFilterHost {
  readonly contextKey: string;
  readonly searchTitle: string;
  readonly rangeTitle: string;
  readonly progressPrefix: string;
  readonly emptyTargetsMessage: string;
  readonly getTargets: () => readonly ICachedLog[];
  readonly isDisposed: () => boolean;
  readonly onDidChange: () => void;
  readonly onAfterApply?: () => Promise<void> | void;
}

export class HistoryFilterController implements Disposable {
  private _filter: IHistoryFilter = {};
  private _rangeAutoApplied = false;
  private activeRangeLoad?: AbortController;
  private treeView?: TreeView<ILogTreeItem>;

  constructor(private readonly host: IHistoryFilterHost) {}

  public get filter(): IHistoryFilter {
    return this._filter;
  }

  public get rangeAutoApplied(): boolean {
    return this._rangeAutoApplied;
  }

  public get isActive(): boolean {
    return isHistoryFilterActive(this._filter);
  }

  public attachTreeView(view: TreeView<ILogTreeItem>): void {
    this.treeView = view;
    this.updateViewState();
  }

  public dispose(): void {
    this.activeRangeLoad?.abort();
    this.activeRangeLoad = undefined;
    if (this.treeView) {
      void commands.executeCommand("setContext", this.host.contextKey, false);
      this.treeView = undefined;
    }
  }

  public updateViewState(): void {
    const targets = this.host.getTargets();
    if (targets.length === 0 && isHistoryFilterActive(this._filter)) {
      this.activeRangeLoad?.abort();
      this.activeRangeLoad = undefined;
      this._filter = {};
      this._rangeAutoApplied = false;
    }

    const active = isHistoryFilterActive(this._filter);
    if (!this.treeView) {
      return;
    }

    let stats: { matched: number; loaded: number } | undefined;
    if (this._filter.range) {
      let loaded = 0;
      let matched = 0;
      let hasCache = false;
      for (const target of targets) {
        if (target.rangeCache) {
          hasCache = true;
          loaded += target.rangeCache.entries.length;
          for (const entry of target.rangeCache.entries) {
            if (matchesHistoryFilter(entry, this._filter)) {
              matched += 1;
            }
          }
        }
      }
      if (hasCache) {
        stats = { matched, loaded };
      }
    }

    this.treeView.message = formatHistoryFilterMessage(this._filter, stats);
    this.treeView.description = formatHistoryFilterDescription(
      this._filter,
      stats
    );
    void commands.executeCommand("setContext", this.host.contextKey, active);
  }

  public async ensureRangeEntries(
    target: ICachedLog
  ): Promise<ISvnLogEntry[] | undefined> {
    const expectedRange = this._filter.range;
    if (!expectedRange || this.host.isDisposed()) {
      return undefined;
    }
    if (target.rangeCache && target.rangeCache.range === expectedRange) {
      return target.rangeCache.entries;
    }

    this.activeRangeLoad?.abort();
    const controller = new AbortController();
    this.activeRangeLoad = controller;

    try {
      const entries = await fetchRangeEntries(target, expectedRange, {
        signal: controller.signal,
        verbose: false
      });
      if (
        controller.signal.aborted ||
        this.host.isDisposed() ||
        this._filter.range !== expectedRange ||
        !this.host.getTargets().includes(target)
      ) {
        return undefined;
      }
      target.rangeCache = { range: expectedRange, entries };
      this.updateViewState();
      return entries;
    } catch (error) {
      if (
        !(error instanceof SvnCancellationError) &&
        !controller.signal.aborted &&
        !this.host.isDisposed()
      ) {
        window.showErrorMessage(
          `Failed to load ${this.host.progressPrefix}: ${getDisplayErrorMessage(error)}`
        );
      }
      return undefined;
    } finally {
      if (this.activeRangeLoad === controller) {
        this.activeRangeLoad = undefined;
      }
    }
  }

  public async applyRangeFilter(
    range: IHistoryRange,
    options?: { readonly keyword?: string; readonly autoApplied?: boolean }
  ): Promise<boolean> {
    const targets = [...this.host.getTargets()];
    if (this.host.isDisposed() || targets.length === 0) {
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
          title: `Loading ${this.host.progressPrefix} (${range.label})`,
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
            for (const target of targets) {
              if (controller.signal.aborted || this.host.isDisposed()) {
                cancelled = true;
                return;
              }
              const entries = await fetchRangeEntries(target, range, {
                signal: controller.signal,
                verbose: false
              });
              if (controller.signal.aborted || this.host.isDisposed()) {
                cancelled = true;
                return;
              }
              loadedMap.set(target, entries);
            }
          } finally {
            cancelListener.dispose();
          }
        }
      );
    } catch (error) {
      if (error instanceof SvnCancellationError || controller.signal.aborted) {
        cancelled = true;
      } else if (!this.host.isDisposed()) {
        window.showErrorMessage(
          `Failed to load ${this.host.progressPrefix}: ${getDisplayErrorMessage(error)}`
        );
        return false;
      }
    } finally {
      if (this.activeRangeLoad === controller) {
        this.activeRangeLoad = undefined;
      }
    }

    if (cancelled || this.host.isDisposed()) {
      return false;
    }

    const currentTargets = new Set(this.host.getTargets());
    let appliedAny = false;
    for (const [target, entries] of loadedMap) {
      if (currentTargets.has(target)) {
        target.rangeCache = { range, entries };
        appliedAny = true;
      }
    }
    if (!appliedAny) {
      return false;
    }

    const nextKeyword =
      options && "keyword" in options ? options.keyword : this._filter.keyword;
    this._filter = {
      keyword: nextKeyword || undefined,
      range
    };
    this._rangeAutoApplied = options?.autoApplied ?? false;
    this.updateViewState();
    this.host.onDidChange();
    await this.host.onAfterApply?.();
    return true;
  }

  public async applyKeywordFilter(keyword: string): Promise<void> {
    if (this.host.isDisposed() || this.host.getTargets().length === 0) {
      return;
    }
    const trimmed = keyword.trim();
    if (!trimmed) {
      if (this._rangeAutoApplied) {
        this.resetFilterAndRange();
      } else {
        this._filter = { range: this._filter.range };
        this.updateViewState();
        this.host.onDidChange();
      }
      return;
    }

    if (!this._filter.range) {
      await this.applyRangeFilter(createDefaultSearchRange(), {
        keyword: trimmed,
        autoApplied: true
      });
      return;
    }

    this._filter = {
      ...this._filter,
      keyword: trimmed
    };
    this.updateViewState();
    this.host.onDidChange();
    await this.host.onAfterApply?.();
  }

  public clearState(clearRangeCaches = true): void {
    this.activeRangeLoad?.abort();
    this.activeRangeLoad = undefined;
    this._filter = {};
    this._rangeAutoApplied = false;
    if (clearRangeCaches) {
      for (const target of this.host.getTargets()) {
        target.rangeCache = undefined;
      }
    }
  }

  public resetFilterAndRange(): void {
    this.clearState(true);
    this.updateViewState();
    this.host.onDidChange();
  }

  public async promptFilter(): Promise<void> {
    if (this.host.isDisposed()) {
      return;
    }
    const targets = this.host.getTargets();
    if (targets.length === 0) {
      window.showInformationMessage(this.host.emptyTargetsMessage);
      return;
    }

    let loadedCount = 0;
    if (this._filter.range) {
      for (const target of targets) {
        loadedCount += target.rangeCache?.entries.length ?? 0;
      }
    }

    const keyword = await promptHistoryKeyword({
      title: this.host.searchTitle,
      currentKeyword: this._filter.keyword,
      rangeLabel: this._filter.range?.label,
      loadedCount
    });
    if (keyword === undefined) {
      return;
    }
    await this.applyKeywordFilter(keyword);
  }

  public async promptRange(): Promise<void> {
    if (this.host.isDisposed()) {
      return;
    }
    if (this.host.getTargets().length === 0) {
      window.showInformationMessage(this.host.emptyTargetsMessage);
      return;
    }

    const selection = await promptHistoryRange({
      currentRange: this._filter.range,
      title: this.host.rangeTitle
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

  public async loadAll(): Promise<void> {
    if (this.host.isDisposed() || this.host.getTargets().length === 0) {
      return;
    }
    await this.applyRangeFilter(createAllHistoryRange(), {
      autoApplied: false
    });
  }

  public async promptClear(): Promise<void> {
    if (this.host.isDisposed()) {
      return;
    }
    const choice = await promptClearHistoryFilter(this._filter);
    if (!choice) {
      return;
    }
    if (choice === "keyword") {
      if (this._rangeAutoApplied) {
        this.resetFilterAndRange();
      } else {
        this._filter = { range: this._filter.range };
        this.updateViewState();
        this.host.onDidChange();
      }
      return;
    }
    this.resetFilterAndRange();
  }
}
