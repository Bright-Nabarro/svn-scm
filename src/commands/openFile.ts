import {
  Range,
  SourceControlResourceState,
  TextDocument,
  TextDocumentShowOptions,
  TextEditor,
  Uri,
  ViewColumn,
  window,
  workspace
} from "vscode";
import { exists, stat } from "../fs";
import { mapHistoricalLineToCurrent } from "../helpers/lineMapping";
import { Resource } from "../resource";
import { tempSvnFs } from "../temp_svn_fs";
import IncomingChangeNode from "../treeView/nodes/incomingChangeNode";
import { fromSvnUri } from "../uri";
import { pathEquals } from "../util";
import { Command } from "./command";

function resolveHistoricalLocalUri(uri: Uri): Uri | undefined {
  if (uri.scheme === "svn") {
    try {
      const fsPath = fromSvnUri(uri).fsPath;
      return fsPath ? Uri.file(fsPath) : undefined;
    } catch {
      return undefined;
    }
  }
  if (uri.scheme === "tempsvnfs") {
    return tempSvnFs.getRevisionMetadata(uri)?.localUri;
  }
  return undefined;
}

function resolveMappedSelection(
  activeTextEditor: TextEditor | undefined,
  targetDocument: TextDocument
): Range | undefined {
  if (!activeTextEditor) {
    return undefined;
  }

  const activeUri = activeTextEditor.document.uri;
  const targetUri = targetDocument.uri;

  if (
    activeUri.scheme === "file" &&
    targetUri.scheme === "file" &&
    pathEquals(activeUri.fsPath, targetUri.fsPath)
  ) {
    return activeTextEditor.selection;
  }

  const activeLocalUri = resolveHistoricalLocalUri(activeUri);
  if (
    !activeLocalUri ||
    targetUri.scheme !== "file" ||
    !pathEquals(activeLocalUri.fsPath, targetUri.fsPath)
  ) {
    return undefined;
  }

  const sourcePosition = activeTextEditor.selection.active;
  const mapped = mapHistoricalLineToCurrent(
    activeTextEditor.document.getText(),
    targetDocument.getText(),
    sourcePosition.line
  );
  const targetLine = targetDocument.lineAt(mapped.line);
  const character = mapped.exactMatch
    ? Math.min(sourcePosition.character, targetLine.text.length)
    : targetLine.firstNonWhitespaceCharacterIndex;
  return new Range(mapped.line, character, mapped.line, character);
}

export class OpenFile extends Command {
  constructor() {
    super("svn.openFile");
  }

  public async execute(
    arg?: Resource | Uri | IncomingChangeNode,
    ...resourceStates: SourceControlResourceState[]
  ) {
    const preserveFocus = arg instanceof Resource;
    const activeTextEditor = window.activeTextEditor;

    let uris: Uri[] | undefined;
    let reportMissingLocalFile = false;

    const effectiveArg =
      arg === undefined &&
      activeTextEditor &&
      (activeTextEditor.document.uri.scheme === "tempsvnfs" ||
        activeTextEditor.document.uri.scheme === "svn")
        ? activeTextEditor.document.uri
        : arg;

    if (effectiveArg instanceof Uri) {
      if (effectiveArg.scheme === "svn") {
        const localUri = resolveHistoricalLocalUri(effectiveArg);
        if (!localUri) {
          window.showErrorMessage(
            "No local working copy file found for this SVN revision."
          );
          return;
        }
        uris = [localUri];
        reportMissingLocalFile = true;
      } else if (effectiveArg.scheme === "tempsvnfs") {
        const localUri = resolveHistoricalLocalUri(effectiveArg);
        if (!localUri) {
          window.showErrorMessage(
            "No local working copy file found for this historical revision."
          );
          return;
        }
        uris = [localUri];
        reportMissingLocalFile = true;
      } else if (effectiveArg.scheme === "file") {
        uris = [effectiveArg];
      }
    } else if (effectiveArg instanceof IncomingChangeNode) {
      const resource = new Resource(
        effectiveArg.uri,
        effectiveArg.type,
        undefined,
        effectiveArg.props,
        true
      );

      uris = [resource.resourceUri];
    } else {
      const resource = effectiveArg;

      if (!(resource instanceof Resource)) {
        // can happen when called from a keybinding
        // TODO(@JohnstonCode) fix this
        // resource = this.getSCMResource();
      }

      if (resource) {
        uris = [
          ...resourceStates.map(r => r.resourceUri),
          resource.resourceUri
        ];
      }
    }

    if (!uris) {
      return;
    }

    const preview = uris.length === 1 ? true : false;
    for (const uri of uris) {
      if (!uri) {
        continue;
      }

      const fileExists = await exists(uri.fsPath);
      if (!fileExists) {
        if (reportMissingLocalFile) {
          window.showErrorMessage(`Local file does not exist: ${uri.fsPath}`);
          continue;
        }
      } else if ((await stat(uri.fsPath)).isDirectory()) {
        if (reportMissingLocalFile) {
          window.showErrorMessage(
            `Target path is a directory, not a file: ${uri.fsPath}`
          );
        }
        continue;
      }

      const opts: TextDocumentShowOptions = {
        preserveFocus,
        preview,
        viewColumn: ViewColumn.Active
      };

      const document = await workspace.openTextDocument(uri);
      const selection = resolveMappedSelection(activeTextEditor, document);
      if (selection) {
        opts.selection = selection;
      }

      await window.showTextDocument(document, opts);
    }
  }
}
