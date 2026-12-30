import * as assert from "assert";
import * as fs from "node:fs";
import * as path from "path";
import { commands, env, EventEmitter, MarkdownString, Uri } from "vscode";
import { ISvnLogEntry } from "../common/types";
import {
  copyCommitToClipboard,
  findCachedCommit,
  getCommitToolTip,
  ILogTreeItem,
  LogTreeItemKind
} from "../historyView/common";
import {
  createAllHistoryRange,
  parseDateRangeInput,
  parseRevisionRangeInput
} from "../historyView/historyFilter";
import { RepoLogProvider } from "../historyView/repoLogProvider";
import { Repository } from "../repository";
import { SourceControlManager } from "../source_control_manager";
import * as testUtil from "./testUtil";

suite("SVN History Search and Range Tests", () => {
  let repoUri: Uri;
  let checkoutDir: Uri;
  let sourceControlManager: SourceControlManager;
  let repository: Repository;

  suiteSetup(async () => {
    await testUtil.activeExtension();

    repoUri = await testUtil.createRepoServer();
    const repoUrl = testUtil.getSvnUrl(repoUri);
    await testUtil.createStandardLayout(repoUrl);

    checkoutDir = await testUtil.createRepoCheckout(`${repoUrl}/trunk`);

    sourceControlManager = (await commands.executeCommand(
      "svn.getSourceControlManager",
      repoUri
    )) as SourceControlManager;

    await sourceControlManager.tryOpenRepository(checkoutDir.fsPath);
    const opened = sourceControlManager.getRepository(checkoutDir);
    assert.ok(opened);
    repository = opened;
    await repository.initialStatusSettled;

    const authFile = path.join(checkoutDir.fsPath, "auth.ts");
    const billingFile = path.join(checkoutDir.fsPath, "billing.ts");

    fs.writeFileSync(authFile, "export const v = 1;\n");
    await repository.addFiles([authFile]);
    await repository.commitFiles("feat(auth): initial oauth flow", [authFile]);

    fs.writeFileSync(billingFile, "export const b = 1;\n");
    await repository.addFiles([billingFile]);
    await repository.commitFiles("fix(billing): handle invoice rounding", [
      billingFile
    ]);

    fs.writeFileSync(authFile, "export const v = 2;\n");
    await repository.commitFiles("refactor(auth): token cache cleanup", [
      authFile
    ]);
    await repository.updateRevision();
  });

  suiteTeardown(() => {
    if (repository) {
      sourceControlManager.close(repository);
    }
    testUtil.destroyAllTempPaths();
  });

  function createProvider(): {
    provider: RepoLogProvider;
    treeView: {
      message?: string;
      description?: string;
      reveal: () => Promise<void>;
    };
    dispose: () => void;
  } {
    const provider = Object.create(
      RepoLogProvider.prototype
    ) as RepoLogProvider;
    const emitter = new EventEmitter<ILogTreeItem | undefined>();
    const treeView = {
      message: undefined as string | undefined,
      description: undefined as string | undefined,
      reveal: async () => undefined
    };
    const state = provider as any;
    state.sourceControlManager = sourceControlManager;
    state._onDidChangeTreeData = emitter;
    state.logCache = new Map();
    state._dispose = [];
    state.inputBoxes = new Set();
    state.disposed = false;
    state.treeView = treeView;
    state.cacheRepository(repository);

    return {
      provider,
      treeView,
      dispose: () => {
        state._filterController?.dispose();
        state.treeView = undefined;
        emitter.dispose();
      }
    };
  }

  test("direct keyword search defaults to Last 1 Day and re-filters in memory without extra SVN log calls", async () => {
    const { provider, treeView, dispose } = createProvider();
    const originalLog = repository.log.bind(repository);
    let logCalls = 0;
    (repository as any).log = async (
      ...args: Parameters<typeof repository.log>
    ) => {
      logCalls += 1;
      return originalLog(...args);
    };

    try {
      await provider.applyKeywordFilter("auth");
      assert.equal(logCalls, 1);
      assert.match(treeView.message ?? "", /Keyword: "auth"/);
      assert.match(treeView.message ?? "", /Range: Last 1 Day \(min 500\)/);

      const items = await provider.getChildren(undefined);
      const commits = items
        .filter(item => item.kind === LogTreeItemKind.Commit)
        .map(item => item.data as ISvnLogEntry);

      assert.equal(commits.length, 2);
      assert.ok(commits.every(c => c.msg.includes("auth")));

      // Expanding a commit loaded with verbose=false lazily fetches its changed paths.
      const commitItem = items.find(
        item => item.kind === LogTreeItemKind.Commit
      )!;
      const details = await provider.getChildren(commitItem);
      assert.equal(details.length, 1);
      assert.equal(details[0].kind, LogTreeItemKind.CommitDetail);

      // Re-filtering by another keyword (or revision) stays in memory with 0 new SVN log calls.
      const callsBeforeSecondFilter = logCalls;
      await provider.applyKeywordFilter("billing");
      assert.equal(logCalls, callsBeforeSecondFilter);
      const billingItems = await provider.getChildren(undefined);
      const billingCommits = billingItems
        .filter(item => item.kind === LogTreeItemKind.Commit)
        .map(item => item.data as ISvnLogEntry);
      assert.equal(billingCommits.length, 1);
      assert.match(billingCommits[0].msg, /billing/);

      // Clearing keyword when range was auto-applied resets back to default browse mode.
      await provider.applyKeywordFilter("");
      assert.equal(treeView.message, undefined);
      assert.equal(treeView.description, undefined);
    } finally {
      (repository as any).log = originalLog;
      dispose();
    }
  });

  test("closed revision range, beyond-HEAD revision range, empty past date range, and Show All work cleanly", async () => {
    const { provider, treeView, dispose } = createProvider();

    try {
      // Load normal browse cache first to verify reset restores it (single repo is flattened).
      const browseItems = await provider.getChildren(undefined);
      const browseCount = browseItems.filter(
        item => item.kind === LogTreeItemKind.Commit
      ).length;
      assert.ok(browseCount >= 3);

      // Exact closed revision range [2, 3].
      const revRange = parseRevisionRangeInput("2..3")!;
      const loaded = await provider.applyRangeFilter(revRange);
      assert.equal(loaded, true);
      const revCommits = (await provider.getChildren(undefined))
        .filter(item => item.kind === LogTreeItemKind.Commit)
        .map(item => Number((item.data as ISvnLogEntry).revision));
      assert.deepStrictEqual(revCommits, [3, 2]);

      // Revision upper bound exceeding HEAD falls back to HEAD gracefully.
      const highRange = parseRevisionRangeInput("3..99999")!;
      await provider.applyRangeFilter(highRange);
      const highCommits = (await provider.getChildren(undefined))
        .filter(item => item.kind === LogTreeItemKind.Commit)
        .map(item => Number((item.data as ISvnLogEntry).revision));
      assert.ok(highCommits.every(r => r >= 3));
      assert.ok(highCommits.includes(3));

      // Past date range before repo creation returns empty without error.
      const emptyDateRange = parseDateRangeInput("2010-01-01..2010-01-02")!;
      await provider.applyRangeFilter(emptyDateRange);
      const emptyItems = await provider.getChildren(undefined);
      assert.equal(
        emptyItems.filter(item => item.kind === LogTreeItemKind.Commit).length,
        0
      );

      // Load All History loads everything down to r1.
      await provider.applyRangeFilter(createAllHistoryRange());
      const allCommits = (await provider.getChildren(undefined)).filter(
        item => item.kind === LogTreeItemKind.Commit
      );
      assert.ok(allCommits.length >= 3);
      assert.match(treeView.message ?? "", /Range: All History/);

      // Reset restores browse mode cleanly.
      provider.resetFilterAndRange();
      assert.equal(treeView.message, undefined);
      const restored = (await provider.getChildren(undefined)).filter(
        item => item.kind === LogTreeItemKind.Commit
      );
      assert.equal(restored.length, browseCount);
    } finally {
      dispose();
    }
  });

  test("closing the last repository clears active filter banner and ignores stale lazy range fetches", async () => {
    const { provider, treeView, dispose } = createProvider();
    const state = provider as any;

    try {
      await provider.applyKeywordFilter("auth");
      assert.match(treeView.message ?? "", /Keyword: "auth"/);

      // Removing the last repository clears stale filter state and banner.
      state.sourceControlManager = { repositories: [] };
      state.removeCachedRepository(repository);
      assert.equal(treeView.message, undefined);
      assert.equal(treeView.description, undefined);

      // Stale lazy ensureRangeEntries after reset must not repopulate rangeCache.
      state.sourceControlManager = sourceControlManager;
      state.cacheRepository(repository);
      await provider.applyRangeFilter(createAllHistoryRange());
      const cached = state.logCache.values().next().value;
      cached.rangeCache = undefined;

      let resolveLog!: (entries: ISvnLogEntry[]) => void;
      const pendingLog = new Promise<ISvnLogEntry[]>(resolve => {
        resolveLog = resolve;
      });
      const originalLog = repository.log.bind(repository);
      (repository as any).log = () => pendingLog;

      try {
        const lazyFetch = state.filterController.ensureRangeEntries(cached);
        provider.resetFilterAndRange();
        resolveLog([
          {
            revision: "99",
            author: "tester",
            date: new Date().toISOString(),
            msg: "late",
            paths: []
          }
        ]);
        const result = await lazyFetch;
        assert.equal(result, undefined);
        assert.equal(cached.rangeCache, undefined);
      } finally {
        (repository as any).log = originalLog;
      }
    } finally {
      dispose();
    }
  });

  test("commit tooltips render interactive trusted Markdown with working copy links", async () => {
    const { provider, dispose } = createProvider();
    const state = provider as any;
    try {
      const children = await provider.getChildren(undefined);
      const commitNode = children.find(
        item => item.kind === LogTreeItemKind.Commit
      );
      assert.ok(commitNode, "expected at least one commit item");
      const treeItem = await provider.getTreeItem(commitNode);
      assert.ok(treeItem.tooltip instanceof MarkdownString);
      assert.equal(treeItem.tooltip.supportThemeIcons, true);
      assert.deepStrictEqual(treeItem.tooltip.isTrusted, {
        enabledCommands: ["svn.repolog.copyrevision", "svn.repolog.copymsg"]
      });
      assert.ok(
        treeItem.tooltip.value.includes("](command:svn.repolog.copyrevision?"),
        "tooltip must include a markdown link so VS Code keeps hover interactive"
      );
      assert.ok(
        treeItem.tooltip.value.includes("](command:svn.repolog.copymsg?"),
        "tooltip must include Copy Message command link"
      );

      const sampleCommit: ISvnLogEntry = {
        revision: "735423",
        author: "alice@example.com",
        date: "2026-12-29T07:04:59.000Z",
        msg: "line1 [fake](command:evil)\nline2 <script>x</script>",
        paths: []
      };
      const md = getCommitToolTip(sampleCommit, {
        copyRevisionCommand: "svn.repolog.copyrevision",
        copyMessageCommand: "svn.repolog.copymsg",
        copyMessageArgs: ["735423", "repo-key"]
      });
      const escape = (v: string) => new MarkdownString().appendText(v).value;
      assert.ok(md.value.includes(escape("alice@example.com")));
      assert.ok(
        md.value.includes(
          `${escape("line1 [fake](command:evil)")}  \n${escape("line2 <script>x</script>")}`
        )
      );
      assert.ok(!md.value.includes("](command:evil)"));

      const emptyMd = getCommitToolTip(
        { ...sampleCommit, msg: "   " },
        {
          copyRevisionCommand: "svn.repolog.copyrevision",
          copyMessageCommand: "svn.repolog.copymsg",
          copyMessageArgs: ["735423", "repo-key"]
        }
      );
      assert.ok(emptyMd.value.includes("*(no commit message)*"));

      const cached = state.logCache.values().next().value;
      cached.rangeCache = {
        range: createAllHistoryRange(),
        entries: [sampleCommit]
      };
      assert.strictEqual(findCachedCommit(cached, "735423"), sampleCommit);

      const copied: string[] = [];
      const origClipboard = env.clipboard;
      const descriptor = Object.getOwnPropertyDescriptor(env, "clipboard");
      Object.defineProperty(env, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            copied.push(text);
          }
        }
      });
      try {
        await copyCommitToClipboard("revision", "735423");
        await copyCommitToClipboard("msg", "735423", rev =>
          findCachedCommit(cached, rev)
        );
        await copyCommitToClipboard("msg", {
          kind: LogTreeItemKind.Commit,
          data: sampleCommit
        });
      } finally {
        if (descriptor) {
          Object.defineProperty(env, "clipboard", descriptor);
        } else {
          (env as any).clipboard = origClipboard;
        }
      }
      assert.deepStrictEqual(copied, [
        "735423",
        sampleCommit.msg,
        sampleCommit.msg
      ]);
    } finally {
      dispose();
    }
  });
});
