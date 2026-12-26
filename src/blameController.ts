import * as path from "path";
import {
  commands,
  Disposable,
  env,
  languages,
  ProgressLocation,
  TextDocument,
  TextDocumentChangeEvent,
  TextEditor,
  Uri,
  window,
  workspace
} from "vscode";
import { BlameSession } from "./blameSession";
import { SvnBlameLine } from "./parser/blameParser";
import { Repository } from "./repository";
import {
  RepositoryResolution,
  SourceControlManager
} from "./source_control_manager";
import { SvnCancellationError } from "./svnProcess";
import { canBlameStatus } from "./blameEligibility";
import { Status, SvnUriAction } from "./common/types";
import {
  blameAuthorPalette,
  BlameIgnoreWhitespace,
  blameIgnoreWhitespace
} from "./helpers/settingValues";
import { toSvnUri } from "./uri";

interface PendingBlame {
  repository?: Repository;
  controller: AbortController;
  blame?: boolean;
  fileBlame?: boolean;
  fileBlameColumnVisible?: boolean;
}

export class BlameController implements Disposable {
  private readonly sessions = new Map<string, BlameSession>();
  private readonly pendingBlame = new Map<string, PendingBlame>();
  private readonly disposables: Disposable[] = [];
  private readonly selectionTimers = new Map<
    TextEditor,
    ReturnType<typeof setTimeout>
  >();
  private readonly renderTimers = new Map<
    TextEditor,
    ReturnType<typeof setTimeout>
  >();
  private disposed = false;

  constructor(private readonly sourceControlManager: SourceControlManager) {
    this.disposables.push(
      commands.registerCommand("svn.blame.show", () => this.showActive()),
      commands.registerCommand("svn.blame.hide", () => this.hideActive()),
      commands.registerCommand("svn.blame.toggleFile", () =>
        this.toggleFileActive()
      ),
      commands.registerCommand(
        "svn.blame.toggleFileBlameColumn",
        (resource?: { uri?: Uri }) => this.toggleFileBlameColumn(resource?.uri)
      ),
      commands.registerCommand(
        "svn.blame.copyRevision",
        async (revision?: string) => {
          if (typeof revision === "string" && /^\d+$/.test(revision)) {
            await env.clipboard.writeText(revision);
          }
        }
      ),
      commands.registerCommand(
        "svn.blame.openRevisionLog",
        async (workspaceRoot?: string, revision?: string) => {
          if (
            typeof workspaceRoot !== "string" ||
            !workspaceRoot ||
            typeof revision !== "string" ||
            !/^\d+$/.test(revision)
          ) {
            return;
          }
          const resource = toSvnUri(
            Uri.file(workspaceRoot),
            SvnUriAction.LOG_REVISION,
            { revision: Number(revision) }
          );
          const uri = resource.with({
            path: path.posix.join(resource.path, "svn.log")
          });
          await commands.executeCommand<void>("vscode.open", uri);
        }
      ),
      languages.registerHoverProvider(
        { scheme: "file" },
        {
          provideHover: (document, position, token) =>
            this.sessions
              .get(document.uri.fsPath)
              ?.getFileBlameHover(document, position, token)
        }
      ),
      window.onDidChangeActiveTextEditor(
        editor => void this.onActiveEditor(editor)
      ),
      window.onDidChangeVisibleTextEditors(editors =>
        this.onVisibleEditors(editors)
      ),
      window.onDidChangeTextEditorSelection(event =>
        this.schedule(
          event.textEditor,
          this.selectionTimers,
          75,
          () => void this.sessionFor(event.textEditor)?.select(event.textEditor)
        )
      ),
      window.onDidChangeTextEditorVisibleRanges(event => {
        if (this.disposed) return;

        const session = this.sessionFor(event.textEditor);
        if (!session) return;

        // The column must cover the new viewport immediately; only the
        // per-revision gutter work is debounced.
        session.renderFileBlame(event.textEditor);
        this.schedule(event.textEditor, this.renderTimers, 50, () =>
          session.renderGutter(event.textEditor)
        );
      }),
      workspace.onDidChangeTextDocument(event => this.onDocumentChange(event)),
      workspace.onDidSaveTextDocument(document =>
        this.restartAutoBlame(document)
      ),
      workspace.onDidChangeConfiguration(event => {
        if (event.affectsConfiguration("svn.blame.gutter")) {
          for (const editor of window.visibleTextEditors) {
            this.sessionFor(editor)?.render(editor);
          }
        }
        const affectsAuthorPalette = event.affectsConfiguration(
          "svn.blame.authorPalette"
        );
        const affectsDisplay =
          affectsAuthorPalette ||
          event.affectsConfiguration("svn.blame.authorSeparator") ||
          event.affectsConfiguration("svn.blame.columnWidth") ||
          event.affectsConfiguration("svn.blame.compactConsecutiveLines") ||
          event.affectsConfiguration("svn.blame.authorBackgroundOpacity") ||
          event.affectsConfiguration("svn.blame.inline");
        if (affectsDisplay) {
          const updatedPaletteSessions = new Set<BlameSession>();
          for (const editor of window.visibleTextEditors) {
            const session = this.sessionFor(editor);
            if (!session) continue;
            if (affectsAuthorPalette && !updatedPaletteSessions.has(session)) {
              const palette = blameAuthorPalette(
                workspace
                  .getConfiguration("svn", editor.document.uri)
                  .get("blame.authorPalette")
              );
              session.updateAuthorPalette(palette);
              updatedPaletteSessions.add(session);
            }
            session.refreshDecorations(editor);
          }
        }
        if (event.affectsConfiguration("svn.blame.ignoreWhitespace")) {
          this.reloadActiveSessions();
        }
        if (event.affectsConfiguration("svn.blame.auto")) {
          void this.onActiveEditor(window.activeTextEditor);
        }
      }),
      workspace.onDidCloseTextDocument(document =>
        this.clear(document.uri.fsPath)
      ),
      sourceControlManager.onDidCloseRepository(repository =>
        this.clearRepository(repository)
      ),
      sourceControlManager.onDidOpenRepository(
        () => void this.onActiveEditor(window.activeTextEditor)
      )
    );

    void this.onActiveEditor(window.activeTextEditor);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const timers of [this.selectionTimers, this.renderTimers]) {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    }

    for (const disposable of this.disposables.splice(0)) disposable.dispose();

    const files = new Set([
      ...this.sessions.keys(),
      ...this.pendingBlame.keys()
    ]);
    for (const file of files) this.clear(file);
  }

  private sessionFor(editor: TextEditor): BlameSession | undefined {
    return this.sessions.get(editor.document.uri.fsPath);
  }

  private schedule(
    editor: TextEditor,
    timers: Map<TextEditor, ReturnType<typeof setTimeout>>,
    delay: number,
    callback: () => void
  ): void {
    if (this.disposed || !this.sessionFor(editor)) return;
    clearTimeout(timers.get(editor));
    timers.set(
      editor,
      setTimeout(() => {
        timers.delete(editor);
        if (!this.disposed && !editor.document.isClosed) callback();
      }, delay)
    );
  }

  private liveEditorsForFile(file: string): TextEditor[] {
    const editors: TextEditor[] = [];
    for (const visible of window.visibleTextEditors) {
      if (
        visible.document.uri.scheme === "file" &&
        visible.document.uri.fsPath === file &&
        !visible.document.isClosed
      ) {
        editors.push(visible);
      }
    }

    const active = window.activeTextEditor;
    if (
      active &&
      active.document.uri.scheme === "file" &&
      active.document.uri.fsPath === file &&
      !active.document.isClosed &&
      !editors.includes(active)
    ) {
      editors.push(active);
    }

    return editors;
  }

  private renderSiblingEditors(
    session: BlameSession,
    file: string,
    exclude?: TextEditor
  ): void {
    for (const visible of this.liveEditorsForFile(file)) {
      if (visible !== exclude) {
        session.render(visible);
      }
    }
  }

  private onVisibleEditors(editors: readonly TextEditor[]): void {
    if (this.disposed) return;

    for (const editor of editors) {
      if (editor.document.uri.scheme !== "file" || editor.document.isClosed) {
        continue;
      }
      const session = this.sessionFor(editor);
      if (!session) continue;

      session.render(editor);
      if (editor === window.activeTextEditor) {
        void session.select(editor);
      }
    }
  }

  private async onActiveEditor(editor?: TextEditor): Promise<void> {
    if (
      !editor ||
      editor.document.uri.scheme !== "file" ||
      editor.document.isClosed
    ) {
      return;
    }

    const existing = this.sessionFor(editor);
    if (existing) {
      existing.render(editor);
      await existing.select(editor);
      return;
    }

    if (
      workspace
        .getConfiguration("svn", editor.document.uri)
        .get<boolean>("blame.auto")
    ) {
      await this.show(editor, false);
    }
  }

  private async showActive(): Promise<void> {
    const editor = window.activeTextEditor;
    if (editor) await this.show(editor, true);
  }

  private hideActive(): void {
    const editor = window.activeTextEditor;
    if (editor) this.clear(editor.document.uri.fsPath);
  }

  private toggleFileBlameColumn(uri?: Uri): void {
    const active = window.activeTextEditor;
    const editor = uri
      ? (window.visibleTextEditors.find(
          visible => visible.document.uri.toString() === uri.toString()
        ) ??
        (active?.document.uri.toString() === uri.toString()
          ? active
          : undefined))
      : active;
    if (!editor || editor.document.uri.scheme !== "file") return;
    const session = this.sessionFor(editor);
    if (!session) return;

    session.toggleFileBlameColumn(editor);
    const documentUri = editor.document.uri.toString();
    for (const visible of window.visibleTextEditors) {
      if (
        visible !== editor &&
        visible.document.uri.toString() === documentUri
      ) {
        session.renderFileBlame(visible);
      }
    }
  }

  public async toggleActive(): Promise<void> {
    const editor = window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== "file") return;

    const file = editor.document.uri.fsPath;
    const pending = this.pendingBlame.get(file);
    if (pending) {
      if (pending.blame) {
        pending.blame = false;
        if (!pending.fileBlame) {
          pending.controller.abort();
          this.pendingBlame.delete(file);
        }
      } else {
        pending.blame = true;
      }
      return;
    }

    const existing = this.sessions.get(file);
    if (existing) {
      if (!existing.isBlameEnabled()) {
        existing.setBlameEnabled(editor, true);
        this.renderSiblingEditors(existing, file, editor);
      } else {
        existing.setBlameEnabled(editor, false);
        if (!existing.isFileBlameEnabled()) {
          this.clear(file);
        } else {
          this.renderSiblingEditors(existing, file, editor);
        }
      }
      return;
    }

    await this.show(editor, true);
  }

  private async toggleFileActive(): Promise<void> {
    const editor = window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== "file") return;

    const file = editor.document.uri.fsPath;
    const pending = this.pendingBlame.get(file);
    if (pending) {
      if (pending.fileBlame) {
        return;
      }
      pending.fileBlame = true;
      return;
    }

    const existing = this.sessions.get(file);
    if (existing) {
      if (existing.isFileBlameEnabled() && !existing.isBlameEnabled()) {
        this.clear(file);
      } else {
        existing.toggleFileBlame(editor);
        this.renderSiblingEditors(existing, file, editor);
      }
      return;
    }

    await this.show(editor, true, true, false);
  }

  private async show(
    editor: TextEditor,
    interactive: boolean,
    initialFileBlame = false,
    initialBlame = true,
    initialFileBlameColumnVisible = true
  ): Promise<void> {
    const document = editor.document;
    const file = document.uri.fsPath;

    if (document.uri.scheme !== "file") return;
    if (document.isDirty) {
      if (interactive) {
        window.showInformationMessage(
          "Save the file before showing SVN blame."
        );
      }
      return;
    }

    const existing = this.sessions.get(file);
    if (existing) {
      let selected = false;
      if (initialFileBlame) {
        if (!existing.isFileBlameEnabled()) {
          existing.setFileBlameEnabled(editor, true);
          selected = true;
        } else {
          existing.render(editor);
        }
      }
      if (!initialFileBlameColumnVisible) {
        existing.hideFileBlameColumn();
      }
      if (initialBlame) {
        if (existing.isBlameEnabled()) {
          if (!initialFileBlame) existing.render(editor);
        } else {
          existing.setBlameEnabled(editor, true);
          selected = true;
        }
      }
      if (!initialFileBlame && !initialBlame) {
        existing.render(editor);
      }
      this.renderSiblingEditors(existing, file, editor);
      if (!selected) {
        await existing.select(editor);
      }
      return;
    }
    const pending = this.pendingBlame.get(file);
    if (pending) {
      if (initialFileBlame) {
        pending.fileBlame = true;
        pending.fileBlameColumnVisible = initialFileBlameColumnVisible;
      }
      if (initialBlame) pending.blame = true;
      return;
    }

    const request: PendingBlame = {
      controller: new AbortController(),
      blame: initialBlame || undefined,
      fileBlame: initialFileBlame || undefined,
      fileBlameColumnVisible: initialFileBlame
        ? initialFileBlameColumnVisible
        : undefined
    };
    const documentVersion = document.version;
    this.pendingBlame.set(file, request);

    try {
      let resolution = await this.sourceControlManager.getRepositoryFromUri(
        document.uri
      );
      if (
        !this.isRequestCurrent(file, request, document, documentVersion) ||
        !this.canBlameResolution(resolution, interactive)
      ) {
        return;
      }
      let repository = resolution.repository;

      request.repository = repository;

      if (repository.isInitialStatusPending) {
        await repository.initialStatusSettled;
        if (!this.isRequestCurrent(file, request, document, documentVersion)) {
          return;
        }

        resolution = await this.sourceControlManager.getRepositoryFromUri(
          document.uri
        );
        if (
          !this.isRequestCurrent(file, request, document, documentVersion) ||
          !this.canBlameResolution(resolution, interactive)
        ) {
          return;
        }
        repository = resolution.repository;
        request.repository = repository;
      }

      const config = workspace.getConfiguration("svn", document.uri);
      const ignoreWhitespace = blameIgnoreWhitespace(
        config.get("blame.ignoreWhitespace")
      );
      const lines = await this.runBlame(
        repository,
        file,
        request,
        ignoreWhitespace,
        interactive
      );
      if (!this.isRequestCurrent(file, request, document, documentVersion)) {
        return;
      }

      const authorPalette = blameAuthorPalette(
        workspace
          .getConfiguration("svn", document.uri)
          .get("blame.authorPalette")
      );
      const session = new BlameSession(
        repository,
        lines,
        request.fileBlame ?? false,
        request.blame ?? false,
        request.fileBlameColumnVisible ?? true,
        authorPalette
      );
      this.sessions.set(file, session);

      const liveEditors = this.liveEditorsForFile(file);
      const renderTargets =
        liveEditors.length > 0
          ? liveEditors
          : !window.activeTextEditor &&
              window.visibleTextEditors.length === 0 &&
              !editor.document.isClosed
            ? [editor]
            : [];
      for (const target of renderTargets) {
        session.render(target);
      }
      const activeTarget =
        renderTargets.find(target => target === window.activeTextEditor) ??
        renderTargets[0];
      if (activeTarget) {
        await session.select(activeTarget);
      }
    } catch (error) {
      if (
        !(error instanceof SvnCancellationError) &&
        !request.controller.signal.aborted &&
        this.pendingBlame.get(file) === request
      ) {
        window.showErrorMessage(
          `SVN blame failed: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    } finally {
      if (this.pendingBlame.get(file) === request) {
        this.pendingBlame.delete(file);
      }
    }
  }

  private async runBlame(
    repository: Repository,
    file: string,
    request: PendingBlame,
    ignoreWhitespace: BlameIgnoreWhitespace,
    showProgress: boolean
  ): Promise<SvnBlameLine[]> {
    const execute = (): Promise<SvnBlameLine[]> => {
      const { signal } = request.controller;
      if (signal.aborted) {
        return Promise.reject(new SvnCancellationError());
      }
      return new Promise<SvnBlameLine[]>((resolve, reject) => {
        const onAbort = () => reject(new SvnCancellationError());
        signal.addEventListener("abort", onAbort, { once: true });
        repository.blame(file, signal, ignoreWhitespace).then(
          lines => {
            signal.removeEventListener("abort", onAbort);
            resolve(lines);
          },
          error => {
            signal.removeEventListener("abort", onAbort);
            reject(error);
          }
        );
      });
    };

    if (!showProgress) {
      return execute();
    }

    const fileName = path.basename(file);
    const title = request.fileBlame
      ? `Loading SVN File Blame (${fileName})`
      : `Loading SVN Blame (${fileName})`;

    return window.withProgress(
      {
        location: ProgressLocation.Notification,
        title,
        cancellable: true
      },
      async (_progress, token) => {
        const cancel = () => {
          if (this.pendingBlame.get(file) === request) {
            this.pendingBlame.delete(file);
          }
          request.controller.abort();
        };
        const subscription = token.onCancellationRequested(cancel);
        if (token.isCancellationRequested) {
          cancel();
        }
        try {
          return await execute();
        } finally {
          subscription.dispose();
        }
      }
    );
  }

  private onDocumentChange(event: TextDocumentChangeEvent): void {
    const file = event.document.uri.fsPath;
    const pending = this.pendingBlame.get(file);
    if (pending) {
      pending.controller.abort();
      this.pendingBlame.delete(file);
    }

    const session = this.sessions.get(file);
    if (session) {
      session.applyDocumentChange(
        event,
        window.visibleTextEditors.filter(
          editor => editor.document === event.document
        )
      );
    }

    if (!event.document.isDirty) {
      this.restartAutoBlame(event.document, pending);
    }
  }

  private reloadActiveSessions(): void {
    const reloaded = new Set<string>();
    for (const editor of window.visibleTextEditors) {
      const document = editor.document;
      if (document.uri.scheme !== "file" || document.isDirty) {
        continue;
      }
      const file = document.uri.fsPath;
      if (reloaded.has(file)) {
        continue;
      }
      const session = this.sessions.get(file);
      if (!session) {
        continue;
      }
      const fileBlameEnabled = session.isFileBlameEnabled();
      const blameEnabled = session.isBlameEnabled();
      if (!fileBlameEnabled && !blameEnabled) {
        continue;
      }
      const fileBlameColumnVisible = session.isFileBlameColumnVisible();
      reloaded.add(file);
      this.clear(file);
      void this.show(
        editor,
        false,
        fileBlameEnabled,
        blameEnabled,
        fileBlameColumnVisible
      );
    }
  }

  private restartAutoBlame(
    document: TextDocument,
    abortedPending?: PendingBlame
  ): void {
    const editor = window.activeTextEditor;
    if (
      editor?.document !== document ||
      !workspace
        .getConfiguration("svn", document.uri)
        .get<boolean>("blame.auto")
    ) {
      return;
    }

    const file = document.uri.fsPath;
    const session = this.sessions.get(file);
    const pending = this.pendingBlame.get(file) ?? abortedPending;
    const hasPriorState = Boolean(session || pending);
    const fileBlameEnabled =
      session?.isFileBlameEnabled() ?? pending?.fileBlame ?? false;
    const blameEnabled = hasPriorState
      ? (session?.isBlameEnabled() ?? pending?.blame ?? false)
      : true;
    const fileBlameColumnVisible =
      session?.isFileBlameColumnVisible() ??
      pending?.fileBlameColumnVisible ??
      true;
    this.clear(file);
    if (!fileBlameEnabled && !blameEnabled) {
      return;
    }
    void this.show(
      editor,
      false,
      fileBlameEnabled,
      blameEnabled,
      fileBlameColumnVisible
    );
  }

  private isRequestCurrent(
    file: string,
    request: PendingBlame,
    document: TextDocument,
    initialVersion: number
  ): boolean {
    return (
      !this.disposed &&
      !request.controller.signal.aborted &&
      this.pendingBlame.get(file) === request &&
      !document.isClosed &&
      !document.isDirty &&
      document.version === initialVersion
    );
  }

  private canBlameResolution(
    resolution: RepositoryResolution | null,
    interactive: boolean
  ): resolution is RepositoryResolution {
    if (!resolution) {
      return false;
    }

    const resource = resolution.resource;
    if (!resource || canBlameStatus(resource.type)) {
      return true;
    }

    if (interactive) {
      window.showInformationMessage(
        resource.type === Status.ADDED || resource.type === Status.REPLACED
          ? "SVN blame requires committed history. Commit the file first."
          : "SVN blame requires committed history. Add and commit the file first."
      );
    }
    return false;
  }

  private clear(file: string): void {
    for (const timers of [this.selectionTimers, this.renderTimers]) {
      for (const [editor, timer] of timers) {
        if (editor.document.uri.fsPath === file) {
          clearTimeout(timer);
          timers.delete(editor);
        }
      }
    }
    this.pendingBlame.get(file)?.controller.abort();
    this.pendingBlame.delete(file);

    this.sessions.get(file)?.dispose();
    this.sessions.delete(file);
  }

  private clearRepository(repository: Repository): void {
    const files = new Set<string>();

    for (const [file, session] of this.sessions) {
      if (session.repository === repository) files.add(file);
    }
    for (const [file, request] of this.pendingBlame) {
      if (request.repository === repository) files.add(file);
    }

    for (const file of files) this.clear(file);
  }
}
