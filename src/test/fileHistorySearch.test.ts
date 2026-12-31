import * as assert from "assert";
import * as fs from "node:fs";
import * as path from "path";
import {
  commands,
  EventEmitter,
  MarkdownString,
  Uri,
  window,
  workspace
} from "vscode";
import { ISvnLogEntry, SvnUriAction } from "../common/types";
import { ILogTreeItem, LogTreeItemKind, openDiff } from "../historyView/common";
import {
  createAllHistoryRange,
  parseRevisionRangeInput
} from "../historyView/historyFilter";
import { ItemLogProvider } from "../historyView/itemLogProvider";
import { Repository } from "../repository";
import { SourceControlManager } from "../source_control_manager";
import { toSvnUri } from "../uri";
import * as testUtil from "./testUtil";

suite("File History Search and Range Tests", () => {
  let repoUri: Uri;
  let checkoutDir: Uri;
  let sourceControlManager: SourceControlManager;
  let repository: Repository;
  let authFile: string;
  let otherFile: string;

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

    authFile = path.join(checkoutDir.fsPath, "auth-history.ts");
    otherFile = path.join(checkoutDir.fsPath, "other-history.ts");

    fs.writeFileSync(authFile, "export const v = 1;\n");
    fs.writeFileSync(otherFile, "export const o = 1;\n");
    await repository.addFiles([authFile, otherFile]);
    await repository.commitFiles("feat(auth): initial token", [
      authFile,
      otherFile
    ]);

    fs.writeFileSync(authFile, "export const v = 2;\n");
    await repository.commitFiles("fix(cache): warm session cache", [authFile]);

    fs.writeFileSync(authFile, "export const v = 3;\n");
    await repository.commitFiles("refactor(auth): rotate signing key", [
      authFile
    ]);
    await repository.updateRevision();
  });

  suiteTeardown(async () => {
    await commands.executeCommand("workbench.action.closeAllEditors");
    if (repository) {
      sourceControlManager.close(repository);
    }
    testUtil.destroyAllTempPaths();
  });

  teardown(async () => {
    await commands.executeCommand("workbench.action.closeAllEditors");
  });

  function createProvider(): {
    provider: ItemLogProvider;
    treeView: { message?: string; description?: string };
    dispose: () => void;
  } {
    const provider = Object.create(
      ItemLogProvider.prototype
    ) as ItemLogProvider;
    const emitter = new EventEmitter<ILogTreeItem | undefined>();
    const treeView = {
      message: undefined as string | undefined,
      description: undefined as string | undefined
    };
    const state = provider as any;
    state.sourceControlManager = sourceControlManager;
    state._onDidChangeTreeData = emitter;
    state._dispose = [];
    state.disposed = false;
    state.treeView = treeView;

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

  test("single-file keyword search defaults to Last 1 Day (min 500), re-filters in memory, and diffs true predecessor", async () => {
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
      const doc = await workspace.openTextDocument(authFile);
      const editor = await window.showTextDocument(doc);
      await provider.refresh(undefined, editor);

      const roots = await provider.getChildren(undefined);
      assert.equal(roots.length, 1);

      logCalls = 0;
      await provider.applyKeywordFilter("auth");
      assert.equal(logCalls, 1);
      assert.match(treeView.message ?? "", /Keyword: "auth"/);
      assert.match(treeView.message ?? "", /Range: Last 1 Day \(min 500\)/);

      const filteredItems = await provider.getChildren(roots[0]);
      const filteredCommits = filteredItems
        .filter(item => item.kind === LogTreeItemKind.Commit)
        .map(item => item.data as ISvnLogEntry);
      // Matches r4 ("refactor(auth)") and r2 ("feat(auth)"), skipping r3 ("fix(cache)").
      assert.equal(filteredCommits.length, 2);

      // Opening diff on the newest filtered commit (r4) must diff against its true predecessor (r3), not r2!
      const originalExecute = commands.executeCommand;
      let diffTitle: string | undefined;
      (commands as any).executeCommand = async (
        cmd: string,
        ...args: any[]
      ) => {
        if (cmd === "vscode.diff") {
          diffTitle = args[2];
          return undefined;
        }
        return originalExecute(cmd, ...args);
      };
      try {
        await provider.openDiffCmd(filteredItems[0]);
        assert.equal(diffTitle, "auth-history.ts (3 : 4)");
      } finally {
        (commands as any).executeCommand = originalExecute;
      }

      // Re-filtering in memory makes 0 additional SVN log calls.
      const callsBefore = logCalls;
      await provider.applyKeywordFilter("cache");
      assert.equal(logCalls, callsBefore);
      const cacheCommits = (await provider.getChildren(roots[0]))
        .filter(item => item.kind === LogTreeItemKind.Commit)
        .map(item => item.data as ISvnLogEntry);
      assert.equal(cacheCommits.length, 1);
      assert.equal(cacheCommits[0].revision, "3");

      // Switching to another file clears the previous file's filter state.
      const otherDoc = await workspace.openTextDocument(otherFile);
      const otherEditor = await window.showTextDocument(otherDoc);
      await provider.editorChanged(otherEditor);
      assert.equal(treeView.message, undefined);
      assert.equal(treeView.description, undefined);
    } finally {
      (repository as any).log = originalLog;
      dispose();
    }
  });

  test("closed revision range and Show All work for File History and resolve predecessor outside range", async () => {
    const { provider, treeView, dispose } = createProvider();

    try {
      const doc = await workspace.openTextDocument(authFile);
      const editor = await window.showTextDocument(doc);
      await provider.refresh(undefined, editor);
      const roots = await provider.getChildren(undefined);

      // Load only single revision [4, 4]; clicking diff still fetches true predecessor r3!
      await provider.applyRangeFilter(parseRevisionRangeInput("4")!);
      const items = await provider.getChildren(roots[0]);
      const commits = items
        .filter(item => item.kind === LogTreeItemKind.Commit)
        .map(item => item.data as ISvnLogEntry);
      assert.deepStrictEqual(
        commits.map(c => c.revision),
        ["4"]
      );

      const originalExecute = commands.executeCommand;
      let diffTitle: string | undefined;
      (commands as any).executeCommand = async (
        cmd: string,
        ...args: any[]
      ) => {
        if (cmd === "vscode.diff") {
          diffTitle = args[2];
          return undefined;
        }
        return originalExecute(cmd, ...args);
      };
      try {
        await provider.openDiffCmd(items[0]);
        assert.equal(diffTitle, "auth-history.ts (3 : 4)");
      } finally {
        (commands as any).executeCommand = originalExecute;
      }

      // Load All History loads all 3 commits for this file.
      await provider.applyRangeFilter(createAllHistoryRange());
      assert.match(treeView.message ?? "", /Range: All History/);
      const allCommits = (await provider.getChildren(roots[0])).filter(
        item => item.kind === LogTreeItemKind.Commit
      );
      assert.equal(allCommits.length, 3);

      provider.resetFilterAndRange();
      assert.equal(treeView.message, undefined);
    } finally {
      dispose();
    }
  });

  test("File History preserves active search on same-file diff and switches on other-file diff", async () => {
    const { provider, treeView, dispose } = createProvider();

    try {
      const doc = await workspace.openTextDocument(authFile);
      const editor = await window.showTextDocument(doc);
      await provider.refresh(undefined, editor);
      await provider.applyKeywordFilter("auth");
      const loadedItem = (provider as any).currentItem;
      assert.ok(loadedItem);
      assert.match(treeView.message ?? "", /Keyword: "auth"/);

      // Open a historical diff of authFile -> File History keeps current item and active keyword filter.
      await openDiff(repository, loadedItem.svnTarget, "3", "4");
      assert.equal(window.activeTextEditor?.document.uri.scheme, "tempsvnfs");
      await provider.editorChanged(window.activeTextEditor);
      assert.strictEqual((provider as any).currentItem, loadedItem);
      assert.match(treeView.message ?? "", /Keyword: "auth"/);

      // Transient undefined editor while diff tab is active also preserves File History.
      await provider.editorChanged(undefined);
      assert.strictEqual((provider as any).currentItem, loadedItem);

      // Switching to a diff of another file (otherFile) switches File History to otherFile and clears filter.
      const otherInfo = await repository.getInfo(otherFile);
      const otherSvnUri = toSvnUri(
        Uri.file(otherFile),
        SvnUriAction.SHOW,
        {},
        true
      );
      const otherSvnDoc = await workspace.openTextDocument(otherSvnUri);
      const otherSvnEditor = await window.showTextDocument(otherSvnDoc);
      await provider.editorChanged(otherSvnEditor);
      assert.ok((provider as any).currentItem);
      assert.equal(
        (provider as any).currentItem.svnTarget.toString(true),
        Uri.parse(otherInfo.url).toString(true)
      );
      assert.equal(treeView.message, undefined);

      // Non-file svn: LOG URI clears File History.
      const logUri = toSvnUri(Uri.file(checkoutDir.fsPath), SvnUriAction.LOG);
      await provider.editorChanged({ document: { uri: logUri } } as any);
      assert.equal((provider as any).currentItem, undefined);
    } finally {
      dispose();
    }
  });

  test("opening the first file revision previews its committed content", async () => {
    const { provider, dispose } = createProvider();

    try {
      const doc = await workspace.openTextDocument(otherFile);
      const editor = await window.showTextDocument(doc);
      await provider.refresh(undefined, editor);
      const roots = await provider.getChildren(undefined);
      const items = await provider.getChildren(roots[0]);
      const firstCommit = items.find(
        item =>
          item.kind === LogTreeItemKind.Commit &&
          (item.data as ISvnLogEntry).revision === "2"
      );
      assert.ok(firstCommit);

      await provider.openDiffCmd(firstCommit);

      assert.equal(window.activeTextEditor?.document.uri.scheme, "tempsvnfs");
      assert.equal(
        window.activeTextEditor?.document.getText(),
        "export const o = 1;\n"
      );
    } finally {
      dispose();
    }
  });

  test("ItemLogProvider.dispose disposes its event emitter and filter controller", () => {
    const provider = Object.create(
      ItemLogProvider.prototype
    ) as ItemLogProvider;
    const state = provider as any;
    let emitterDisposed = 0;
    let controllerDisposed = 0;
    state._dispose = [];
    state._onDidChangeTreeData = {
      dispose: () => {
        emitterDisposed += 1;
      }
    };
    state._filterController = {
      dispose: () => {
        controllerDisposed += 1;
      }
    };

    provider.dispose();
    assert.equal(emitterDisposed, 1);
    assert.equal(controllerDisposed, 1);
  });

  test("File History commit tooltips render interactive trusted Markdown links", async () => {
    const { provider, dispose } = createProvider();
    try {
      const doc = await workspace.openTextDocument(authFile);
      const editor = await window.showTextDocument(doc);
      await provider.editorChanged(editor);

      const roots = await provider.getChildren(undefined);
      const children = await provider.getChildren(roots[0]);
      const commitNode = children.find(
        item => item.kind === LogTreeItemKind.Commit
      );
      assert.ok(commitNode, "expected at least one file commit item");

      const treeItem = await provider.getTreeItem(commitNode);
      assert.ok(treeItem.tooltip instanceof MarkdownString);
      assert.equal(treeItem.tooltip.supportThemeIcons, true);
      assert.deepStrictEqual(treeItem.tooltip.isTrusted, {
        enabledCommands: ["svn.itemlog.copyrevision", "svn.itemlog.copymsg"]
      });
      assert.ok(
        treeItem.tooltip.value.includes("](command:svn.itemlog.copyrevision?")
      );
      assert.ok(
        treeItem.tooltip.value.includes("](command:svn.itemlog.copymsg?")
      );
    } finally {
      dispose();
    }
  });
});
