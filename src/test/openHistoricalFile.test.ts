import * as assert from "assert";
import * as fs from "node:fs";
import * as path from "path";
import { commands, Selection, Uri, window, workspace } from "vscode";
import { SvnUriAction } from "../common/types";
import { openDiff } from "../historyView/common";
import { Repository } from "../repository";
import { SourceControlManager } from "../source_control_manager";
import { TempSvnFs, tempSvnFs } from "../temp_svn_fs";
import { toSvnUri } from "../uri";
import { pathEquals } from "../util";
import * as testUtil from "./testUtil";

suite("Open Historical File and Line Offset Tests", () => {
  let repoUri: Uri;
  let checkoutDir: Uri;
  let sourceControlManager: SourceControlManager;
  let repository: Repository;
  let filePath: string;
  let fileSvnUrl: Uri;
  let subDir: string;
  let subFilePath: string;
  let subFileUrl: Uri;
  let subFileRevs: [string, string];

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

    filePath = path.join(checkoutDir.fsPath, "service.ts");
    const r1Content = [
      "export function authenticate(user: string) {",
      "  const token = createToken(user);",
      "  return token;",
      "}"
    ].join("\n");
    fs.writeFileSync(filePath, r1Content);
    await repository.addFiles([filePath]);
    await repository.commitFiles("Initial service", [filePath]);

    const r2Content = [
      "export function authenticate(user: string) {",
      "  const normalized = user.trim();",
      "  const token = createToken(normalized);",
      "  return token;",
      "}"
    ].join("\n");
    fs.writeFileSync(filePath, r2Content);
    await repository.commitFiles("Normalize user", [filePath]);

    // Current working copy has 4 extra lines inserted above and modifies line 2.
    const currentContent = [
      "// header 1",
      "// header 2",
      "// header 3",
      "// header 4",
      "export function authenticate(user: string) {",
      "  const normalized = user.trim();",
      "  const token = createSignedToken(normalized);",
      "  return token;",
      "}"
    ].join("\n");
    fs.writeFileSync(filePath, currentContent);
    await repository.updateRevision();

    const info = await repository.getInfo(filePath);
    fileSvnUrl = Uri.parse(info.url);

    const devDir = path.join(checkoutDir.fsPath, "development");
    subDir = path.join(devDir, "server");
    const subFileDir = path.join(subDir, "sync");
    subFilePath = path.join(subFileDir, "bot.py");
    fs.mkdirSync(subFileDir, { recursive: true });
    fs.writeFileSync(
      subFilePath,
      ["def boot():", "    return 1", "def run():", "    return 2"].join("\n")
    );
    await repository.addFiles([devDir]);
    await repository.commitFiles("Add subfolder bot.py", [
      devDir,
      subDir,
      subFileDir,
      subFilePath
    ]);

    fs.writeFileSync(
      subFilePath,
      [
        "def boot():",
        "    return 1",
        "def run():",
        "    return 3",
        "def stop():",
        "    return 4"
      ].join("\n")
    );
    await repository.commitFiles("Update subfolder bot.py", [subFilePath]);

    const subInfo = await repository.getInfo(subFilePath);
    subFileUrl = Uri.parse(subInfo.url);
    const revs = await repository.log(
      "HEAD",
      "1",
      2,
      subFileUrl.toString(true)
    );
    assert.equal(revs.length, 2);
    subFileRevs = [revs[1].revision, revs[0].revision];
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

  test("svn.openFile from tempsvnfs diff opens local file and shifts cursor to matching line", async () => {
    await openDiff(repository, fileSvnUrl, "2", "3");

    const active = window.activeTextEditor;
    assert.ok(active, "diff editor should have an active text editor");
    assert.equal(active.document.uri.scheme, "tempsvnfs");

    const metadata = tempSvnFs.getRevisionMetadata(active.document.uri);
    assert.ok(metadata?.localUri);
    assert.equal(pathEquals(metadata.localUri.fsPath, filePath), true);

    // Move cursor to line 3 (`  return token;`) in r3, which is line 7 in local file.
    active.selection = new Selection(3, 2, 3, 2);

    await commands.executeCommand("svn.openFile", active.document.uri);

    const opened = window.activeTextEditor;
    assert.ok(opened);
    assert.equal(opened.document.uri.scheme, "file");
    assert.equal(pathEquals(opened.document.uri.fsPath, filePath), true);
    assert.equal(opened.selection.active.line, 7);
  });

  test("svn.openFile maps a modified historical line via anchor offset", async () => {
    await openDiff(repository, fileSvnUrl, "2", "3");

    const active = window.activeTextEditor;
    assert.ok(active);
    assert.equal(active.document.uri.scheme, "tempsvnfs");

    // Line 2 in r3 (`  const token = createToken(normalized);`) was edited locally to line 6.
    active.selection = new Selection(2, 0, 2, 0);

    await commands.executeCommand("svn.openFile", active.document.uri);

    const opened = window.activeTextEditor;
    assert.ok(opened);
    assert.equal(opened.document.uri.scheme, "file");
    assert.equal(opened.selection.active.line, 6);
  });

  test("svn.openFile reports an error when the local file does not exist", async () => {
    const missingPath = path.join(checkoutDir.fsPath, "deleted-file.ts");
    const missingTempUri = await tempSvnFs.createTempSvnRevisionFile(
      Uri.parse(`${testUtil.getSvnUrl(repoUri)}/trunk/deleted-file.ts`),
      "2",
      "export const gone = true;\n",
      Uri.file(missingPath)
    );

    const errors: string[] = [];
    const originalShowError = window.showErrorMessage;
    (window as any).showErrorMessage = async (message: string) => {
      errors.push(message);
      return undefined;
    };

    try {
      await commands.executeCommand("svn.openFile", missingTempUri);
      assert.equal(errors.length, 1);
      assert.match(errors[0], /Local file does not exist/i);
    } finally {
      (window as any).showErrorMessage = originalShowError;
      tempSvnFs.delete(missingTempUri);
    }
  });

  test("svn.openFile reports an error when tempsvnfs revision has no local working copy", async () => {
    const remoteOnlyUri = await tempSvnFs.createTempSvnRevisionFile(
      Uri.parse("svn://example.test/repo/trunk/remote-only.ts"),
      "10",
      "export const remoteOnly = true;\n"
    );

    const errors: string[] = [];
    const originalShowError = window.showErrorMessage;
    (window as any).showErrorMessage = async (message: string) => {
      errors.push(message);
      return undefined;
    };

    try {
      await commands.executeCommand("svn.openFile", remoteOnlyUri);
      assert.equal(errors.length, 1);
      assert.match(errors[0], /No local working copy file found/i);
    } finally {
      (window as any).showErrorMessage = originalShowError;
      tempSvnFs.delete(remoteOnlyUri);
    }
  });

  test("svn.openFile from svn: revision maps cursor offset to local file", async () => {
    const svnUri = toSvnUri(Uri.file(filePath), SvnUriAction.SHOW, {}, true);
    const doc = await workspace.openTextDocument(svnUri);
    const editor = await window.showTextDocument(doc);
    // In BASE (r3), line 3 is `  return token;`, which is line 7 in local file.
    editor.selection = new Selection(3, 2, 3, 2);

    await commands.executeCommand("svn.openFile", svnUri);

    const opened = window.activeTextEditor;
    assert.ok(opened);
    assert.equal(opened.document.uri.scheme, "file");
    assert.equal(pathEquals(opened.document.uri.fsPath, filePath), true);
    assert.equal(opened.selection.active.line, 7);
  });

  test("TempSvnFs clears revision metadata on delete and dispose", async () => {
    const fsInstance = new TempSvnFs();
    const svnUri = Uri.parse("svn://example.test/repo/trunk/meta.ts");
    const localUri = Uri.file(filePath);

    const uri1 = await fsInstance.createTempSvnRevisionFile(
      svnUri,
      "1",
      "v1",
      localUri
    );
    const uri2 = await fsInstance.createTempSvnRevisionFile(
      svnUri,
      "2",
      "v2",
      localUri
    );

    assert.equal(fsInstance.getRevisionMetadata(uri1)?.revision, "1");
    assert.equal(
      fsInstance.getRevisionMetadata(uri1)?.localUri?.fsPath,
      localUri.fsPath
    );

    fsInstance.delete(uri1);
    assert.equal(fsInstance.getRevisionMetadata(uri1), undefined);
    assert.equal(fsInstance.getRevisionMetadata(uri2)?.revision, "2");

    fsInstance.dispose();
    assert.equal(fsInstance.getRevisionMetadata(uri2), undefined);
  });

  test("svn.openFile resolves local file when workspace is a subfolder of the working copy", async () => {
    sourceControlManager.close(repository);
    await sourceControlManager.tryOpenRepository(subDir);
    const subRepo = sourceControlManager.getRepository(Uri.file(subDir));
    assert.ok(subRepo);
    await subRepo.initialStatusSettled;

    try {
      await openDiff(subRepo, subFileUrl, subFileRevs[0], subFileRevs[1]);

      const active = window.activeTextEditor;
      assert.ok(active, "diff editor should have an active text editor");
      assert.equal(active.document.uri.scheme, "tempsvnfs");

      const metadata = tempSvnFs.getRevisionMetadata(active.document.uri);
      assert.ok(metadata?.localUri);
      assert.equal(pathEquals(metadata.localUri.fsPath, subFilePath), true);

      active.selection = new Selection(4, 0, 4, 0);
      await commands.executeCommand("svn.openFile", active.document.uri);

      const opened = window.activeTextEditor;
      assert.ok(opened);
      assert.equal(opened.document.uri.scheme, "file");
      assert.equal(pathEquals(opened.document.uri.fsPath, subFilePath), true);
      assert.equal(opened.selection.active.line, 4);
    } finally {
      sourceControlManager.close(subRepo);
      await sourceControlManager.tryOpenRepository(checkoutDir.fsPath);
      const restored = sourceControlManager.getRepository(checkoutDir);
      assert.ok(restored);
      repository = restored;
      await repository.initialStatusSettled;
    }
  });
});
