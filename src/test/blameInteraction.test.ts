import * as assert from "assert";
import {
  CancellationToken,
  CancellationTokenSource,
  commands,
  Disposable,
  EventEmitter,
  extensions,
  Hover,
  HoverProvider,
  languages,
  MarkdownString,
  Position,
  ProgressLocation,
  Range,
  TextEditor,
  Uri,
  window,
  workspace
} from "vscode";
import { BlameController } from "../blameController";
import { BLAME_AUTHOR_PALETTE } from "../blameAuthorColors";
import {
  activeBlameHoverMarkdown,
  BlameDecorations,
  blameHoverMarkdown,
  FILE_BLAME_AUTHOR_BAR_WIDTH_PX,
  fileBlameHoverMarkdown
} from "../blameDecorations";
import { BlameSession } from "../blameSession";
import { SvnBlameLine } from "../parser/blameParser";
import { Repository } from "../repository";
import { SourceControlManager } from "../source_control_manager";
import { SvnCancellationError } from "../svnProcess";
import { ISvnLogEntry, Status } from "../common/types";
import { activeExtension, EXTENSION_ID } from "./testUtil";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

function editor(file: string, line = 0): TextEditor {
  return {
    document: {
      uri: Uri.file(file),
      version: 1,
      isDirty: false,
      isClosed: false
    },
    selection: { active: { line } }
  } as TextEditor;
}

function fullEditor(file: string, line = 0): TextEditor {
  const range = new Range(line, 0, line, 1);
  return {
    document: {
      uri: Uri.file(file),
      version: 1,
      isDirty: false,
      isClosed: false,
      lineCount: 1,
      lineAt: () => ({ text: "x", range })
    },
    selection: { active: new Position(line, 0) },
    visibleRanges: [range],
    setDecorations() {}
  } as unknown as TextEditor;
}

function recordingEditor(file: string, visibleLines: number[], lineCount = 20) {
  const current = new Map<
    unknown,
    readonly { range?: Range; renderOptions?: unknown }[]
  >();
  const calls: Array<{
    decoration: unknown;
    ranges: readonly { range?: Range; renderOptions?: unknown }[];
  }> = [];
  const target = {
    document: {
      uri: Uri.file(file),
      version: 1,
      isDirty: false,
      isClosed: false,
      lineCount,
      lineAt: (line: number) => ({
        text: "x",
        range: new Range(line, 0, line, 1)
      })
    },
    selection: { active: new Position(0, 0) },
    visibleRanges: visibleLines.map(line => new Range(line, 0, line, 1)),
    setDecorations: (
      decoration: unknown,
      ranges: readonly { range?: Range; renderOptions?: unknown }[]
    ) => {
      current.set(decoration, ranges);
      calls.push({ decoration, ranges });
    }
  } as unknown as TextEditor;
  return { editor: target, current, calls };
}

suite("Blame interaction", () => {
  suiteSetup(activeExtension);

  test("contributes the toggle command to the gutter context menu", () => {
    const extension = extensions.getExtension(EXTENSION_ID);
    assert.ok(extension);

    const contributedCommands = extension.packageJSON.contributes
      .commands as Array<{
      command: string;
    }>;
    const commandPalette = extension.packageJSON.contributes.menus
      .commandPalette as Array<{ command: string }>;
    assert.equal(
      contributedCommands.some(item => item.command === "svn.blame.toggle"),
      false
    );
    assert.equal(
      commandPalette.some(item => item.command === "svn.blame.toggle"),
      false
    );
    assert.ok(
      contributedCommands.some(
        item => item.command === "svn.blame.toggleFileBlameColumn"
      )
    );

    const menu = extension.packageJSON.contributes.menus[
      "editor/lineNumber/context"
    ] as Array<{
      command: string;
      when?: string;
      group?: string;
    }>;
    const item = menu.find(
      entry => entry.command === "svn.blame.toggleFileBlameColumn"
    );
    assert.ok(item);
    assert.equal(item.group, "9_svn");
    assert.match(item.when ?? "", /config\.svn\.enabled/);
    assert.match(item.when ?? "", /svnOpenRepositoryCount != 0/);
    assert.match(item.when ?? "", /resourceScheme == file/);
    assert.match(item.when ?? "", /!isInDiffEditor/);
  });

  test("builds author colors during session initialization", () => {
    const session = new BlameSession({} as Repository, [
      {
        line: 1,
        revision: "1",
        author: "alice",
        date: "2025-01-01T00:00:00Z"
      },
      {
        line: 2,
        revision: "2",
        author: "bob",
        date: "2025-01-02T00:00:00Z"
      },
      {
        line: 3,
        revision: "3",
        author: "alice",
        date: "2025-01-03T00:00:00Z"
      }
    ]);

    try {
      assert.deepStrictEqual(
        [...session.getAuthorColors()],
        [
          ["alice", BLAME_AUTHOR_PALETTE[0]],
          ["bob", BLAME_AUTHOR_PALETTE[1]]
        ]
      );
      assert.strictEqual((session as any).uniqueRevisionCount, 3);
    } finally {
      session.dispose();
    }
  });

  test("colors adjacent authors distinctly across the full session blame sequence", () => {
    const lines = [
      ...Array.from({ length: BLAME_AUTHOR_PALETTE.length + 1 }, (_, i) => ({
        line: i + 1,
        revision: String(i + 1),
        author: `author-${i}`
      })),
      {
        line: BLAME_AUTHOR_PALETTE.length + 2,
        revision: String(BLAME_AUTHOR_PALETTE.length + 2),
        author: "author-0"
      }
    ];
    const session = new BlameSession({} as Repository, lines);

    try {
      const colors = session.getAuthorColors();
      assert.strictEqual(colors.get("author-0"), BLAME_AUTHOR_PALETTE[0]);
      assert.strictEqual(colors.get("author-9"), BLAME_AUTHOR_PALETTE[9]);
      assert.strictEqual(
        colors.get(`author-${BLAME_AUTHOR_PALETTE.length}`),
        BLAME_AUTHOR_PALETTE[1]
      );
    } finally {
      session.dispose();
    }
  });

  test("passes session author colors when rendering file blame", () => {
    const session = new BlameSession(
      {} as Repository,
      [
        { line: 1, revision: "1", author: "alice" },
        { line: 2, revision: "2", author: "bob" }
      ],
      true,
      false
    );
    const target = recordingEditor(
      "/blame/author-colors-render.txt",
      [0]
    ).editor;
    const calls: Array<ReadonlyMap<string, string> | undefined> = [];
    (session as any).decorations = {
      renderFileBlame(...args: any[]) {
        calls.push(args[3] as ReadonlyMap<string, string> | undefined);
      },
      clearFileBlame() {},
      clearAuthorGutter() {},
      renderGutter() {},
      clearActive() {},
      renderActive() {},
      dispose() {}
    };

    try {
      session.renderFileBlame(target);
      assert.equal(calls.length, 1);
      assert.strictEqual(calls[0]?.get("alice"), BLAME_AUTHOR_PALETTE[0]);
      assert.strictEqual(calls[0]?.get("bob"), BLAME_AUTHOR_PALETTE[1]);
    } finally {
      session.dispose();
    }
  });

  test("shares a pending revision lookup and decorates the latest selection", async () => {
    const log = deferred<ISvnLogEntry | undefined>();
    let calls = 0;
    let signal!: AbortSignal;
    const session = new BlameSession(
      {
        blameLog: (_file: string, _revision: string, abort: AbortSignal) => {
          calls++;
          signal = abort;
          return log.promise;
        }
      } as unknown as Repository,
      [
        { line: 1, revision: "7" },
        { line: 2, revision: "7" }
      ],
      false,
      true
    );
    const rendered: Array<[number, string | undefined]> = [];
    (session as any).decorations = {
      clearActive() {},
      clearFileBlame() {},
      clearAuthorGutter() {},
      renderGutter() {},
      dispose() {},
      renderActive: (
        target: TextEditor,
        _blame: unknown,
        entry?: ISvnLogEntry | string
      ) => {
        const message = typeof entry === "string" ? entry : entry?.msg;
        rendered.push([target.selection.active.line, message]);
      }
    };
    const target = editor("/blame/shared.txt");
    try {
      const first = session.select(target);
      (target.selection.active as any).line = 1;
      const second = session.select(target);
      assert.equal(calls, 1);
      assert.equal(signal.aborted, false);
      log.resolve({ msg: "shared log" } as ISvnLogEntry);
      await Promise.all([first, second]);
      assert.deepStrictEqual(
        rendered.filter(([, message]) => message),
        [[1, "shared log"]]
      );
      await session.select(target);
      assert.equal(calls, 1);
    } finally {
      session.dispose();
    }
  });

  test("cancels obsolete log requests on revision change and disposal", async () => {
    const requests: Array<{
      signal: AbortSignal;
      result: ReturnType<typeof deferred<ISvnLogEntry | undefined>>;
    }> = [];
    const session = new BlameSession(
      {
        blameLog: (_file: string, _revision: string, signal: AbortSignal) => {
          const result = deferred<ISvnLogEntry | undefined>();
          requests.push({ signal, result });
          return result.promise;
        }
      } as unknown as Repository,
      [
        { line: 1, revision: "7" },
        { line: 2, revision: "8" }
      ],
      false,
      true
    );
    (session as any).decorations = {
      clearActive() {},
      clearFileBlame() {},
      clearAuthorGutter() {},
      renderActive() {},
      renderGutter() {},
      dispose() {}
    };
    const target = editor("/blame/cancel.txt");
    try {
      const first = session.select(target);
      (target.selection.active as any).line = 1;
      const second = session.select(target);
      assert.equal(requests[0].signal.aborted, true);
      assert.equal(requests[1].signal.aborted, false);
      session.dispose();
      assert.equal(requests[1].signal.aborted, true);
      requests.forEach(request => request.result.resolve(undefined));
      await Promise.all([first, second]);
    } finally {
      session.dispose();
    }
  });

  test("keeps placeholders for edited and new lines in the file blame column", () => {
    const {
      editor: target,
      current,
      calls
    } = recordingEditor("/blame/column.txt", [0], 3);
    const decorations = new BlameDecorations();
    try {
      const lines: SvnBlameLine[] = [
        { line: 1, revision: "1" },
        { line: 3, revision: "1" }
      ];
      decorations.renderFileBlame(target, lines, true);

      const nonEmpty = [...current.values()].filter(
        ranges => ranges.length > 0
      );
      assert.equal(nonEmpty.length, 2);
      const lineNumbers = (
        ranges: readonly { range?: Range; renderOptions?: unknown }[]
      ) =>
        ranges.map(item =>
          item instanceof Range ? item.start.line : item.range!.start.line
        );
      assert.deepStrictEqual(
        [...new Set(nonEmpty.flatMap(lineNumbers))].sort((a, b) => a - b),
        [0, 1, 2]
      );
      const leader = nonEmpty.find(ranges => ranges[0].renderOptions);
      assert.ok(leader);
      assert.deepStrictEqual(
        leader.map(item => item.range!.start.line),
        [0, 2]
      );
      const last = calls[calls.length - 1];
      assert.equal(last.ranges.length, 1);
    } finally {
      decorations.dispose();
    }
  });

  test("renders author color bars in a separate gutter", () => {
    const definitions: Array<{
      before?: { width?: string; textDecoration?: string };
      gutterIconPath?: Uri;
      gutterIconSize?: string;
    }> = [];
    const original = window.createTextEditorDecorationType;
    (window as any).createTextEditorDecorationType = (options: unknown) => {
      definitions.push(
        options as {
          before?: { width?: string; textDecoration?: string };
          gutterIconPath?: Uri;
          gutterIconSize?: string;
        }
      );
      return { dispose() {} };
    };
    const decorations = new BlameDecorations();
    const target = recordingEditor("/blame/gutter-colors.txt", [0, 1], 2);
    try {
      decorations.renderAuthorColorGutter(
        target.editor,
        [
          { line: 1, revision: "1", author: "alice" },
          { line: 2, revision: "2", author: "bob" }
        ],
        new Map([
          ["alice", "#112233"],
          ["bob", "#445566"]
        ])
      );

      const gutterTypes = definitions.filter(
        definition => definition.gutterIconPath
      );
      assert.equal(gutterTypes.length, 2);
      const icons = gutterTypes.map(definition =>
        decodeURIComponent(definition.gutterIconPath!.toString())
      );
      for (const icon of icons) {
        assert.match(icon, /<rect /);
        assert.doesNotMatch(icon, /<circle /);
        assert.match(icon, /preserveAspectRatio="none"/);
        assert.match(icon, /fill-opacity="0\.2"/);
        assert.match(
          icon,
          new RegExp(`width="${FILE_BLAME_AUTHOR_BAR_WIDTH_PX}"`)
        );
      }
      assert.ok(icons.some(icon => icon.includes("rgb(17,34,51)")));
      assert.ok(icons.some(icon => icon.includes("rgb(68,85,102)")));
      assert.ok(
        gutterTypes.every(
          definition =>
            definition.gutterIconSize ===
            `${FILE_BLAME_AUTHOR_BAR_WIDTH_PX}px 100%`
        )
      );
    } finally {
      decorations.dispose();
      (window as any).createTextEditorDecorationType = original;
    }
  });

  test("renders the separate author gutter with file blame", () => {
    const definitions: Array<{
      before?: { width?: string };
      gutterIconPath?: Uri;
    }> = [];
    const original = window.createTextEditorDecorationType;
    (window as any).createTextEditorDecorationType = (options: unknown) => {
      definitions.push(
        options as {
          before?: { width?: string };
          gutterIconPath?: Uri;
        }
      );
      return { dispose() {} };
    };
    const decorations = new BlameDecorations();
    const target = recordingEditor("/blame/file-blame-gutter.txt", [0, 1], 2);
    try {
      decorations.renderFileBlame(
        target.editor,
        [
          { line: 1, revision: "1", author: "alice" },
          { line: 2, revision: "2", author: "bob" }
        ],
        true,
        new Map([
          ["alice", "#112233"],
          ["bob", "#445566"]
        ])
      );

      const gutterTypes = definitions.filter(
        definition => definition.gutterIconPath
      );
      const columnTypes = definitions.filter(
        definition => !definition.gutterIconPath
      );
      assert.equal(gutterTypes.length, 2);
      assert.equal(columnTypes.length, 2);
    } finally {
      decorations.dispose();
      (window as any).createTextEditorDecorationType = original;
    }
  });

  test("hides only the file blame column while keeping the author gutter", () => {
    const created: Array<{
      options: { before?: { width?: string }; gutterIconPath?: Uri };
      disposed: boolean;
    }> = [];
    const original = window.createTextEditorDecorationType;
    (window as any).createTextEditorDecorationType = (options: unknown) => {
      const entry = {
        options: options as {
          before?: { width?: string };
          gutterIconPath?: Uri;
        },
        disposed: false
      };
      const decoration = {
        dispose() {
          entry.disposed = true;
        }
      };
      created.push(entry);
      return decoration;
    };
    const decorations = new BlameDecorations();
    const target = recordingEditor("/blame/hide-file-blame-column.txt", [0], 1);
    const lines: SvnBlameLine[] = [{ line: 1, revision: "1", author: "alice" }];
    const colors = new Map([["alice", "#112233"]]);
    try {
      decorations.renderFileBlame(target.editor, lines, true, colors);
      const columnTypes = created.filter(item => !item.options.gutterIconPath);
      const gutterTypes = created.filter(item => item.options.gutterIconPath);
      assert.equal(columnTypes.length, 2);
      assert.equal(gutterTypes.length, 1);

      const callsBeforeHide = target.calls.length;
      decorations.renderFileBlame(target.editor, lines, true, colors, false);

      assert.ok(columnTypes.every(item => item.disposed));
      assert.ok(gutterTypes.every(item => !item.disposed));
      const hideCalls = target.calls.slice(callsBeforeHide);
      assert.ok(hideCalls.length > 0);
      assert.ok(
        hideCalls.every(call =>
          call.ranges.every(range => range instanceof Range)
        )
      );
    } finally {
      decorations.dispose();
      (window as any).createTextEditorDecorationType = original;
    }
  });

  test("renders author gutter across the full document in full file blame mode", () => {
    const { editor: target, calls } = recordingEditor(
      "/blame/gutter-full-document.txt",
      [0],
      500
    );
    const decorations = new BlameDecorations();
    try {
      decorations.renderFileBlame(
        target,
        [
          { line: 1, revision: "1", author: "alice" },
          { line: 400, revision: "2", author: "bob" }
        ],
        true,
        new Map([
          ["alice", "#112233"],
          ["bob", "#445566"]
        ])
      );

      const gutterLines = calls
        .flatMap(call => call.ranges)
        .filter(item => item instanceof Range)
        .map(item => item.start.line + 1);
      assert.deepStrictEqual(
        gutterLines.sort((a, b) => a - b),
        [1, 400]
      );
    } finally {
      decorations.dispose();
    }
  });

  test("renders author color backgrounds behind file blame text", () => {
    const { editor: target, calls } = recordingEditor(
      "/blame/file-blame-background.txt",
      [0],
      5
    );
    const decorations = new BlameDecorations();
    try {
      decorations.renderFileBlame(
        target,
        [
          { line: 1, revision: "1", author: "alice" },
          { line: 2, revision: "1", author: "alice" },
          { line: 3, revision: "2", author: "bob" },
          { line: 5, revision: "3", author: "alice" }
        ],
        true,
        new Map([
          ["alice", "#112233"],
          ["bob", "#445566"]
        ])
      );

      const items = calls
        .flatMap(call => call.ranges)
        .filter(item => !(item instanceof Range))
        .map(item => {
          const before = (
            item as {
              renderOptions?: {
                before?: { contentText?: string; backgroundColor?: string };
              };
            }
          ).renderOptions?.before;
          return {
            line: item.range!.start.line + 1,
            hasLabel: typeof before?.contentText === "string",
            backgroundColor: before?.backgroundColor
          };
        });
      items.sort((left, right) => left.line - right.line);
      assert.deepStrictEqual(items, [
        { line: 1, hasLabel: true, backgroundColor: "rgba(17, 34, 51, 0.2)" },
        { line: 2, hasLabel: true, backgroundColor: "rgba(17, 34, 51, 0.2)" },
        { line: 3, hasLabel: true, backgroundColor: "rgba(68, 85, 102, 0.2)" },
        { line: 4, hasLabel: false, backgroundColor: "transparent" },
        { line: 5, hasLabel: true, backgroundColor: "rgba(17, 34, 51, 0.2)" }
      ]);
    } finally {
      decorations.dispose();
    }
  });

  test("keeps the original revision circles in the blame gutter", () => {
    const definitions: Array<{ gutterIconPath?: Uri }> = [];
    const original = window.createTextEditorDecorationType;
    (window as any).createTextEditorDecorationType = (options: unknown) => {
      definitions.push(options as { gutterIconPath?: Uri });
      return { dispose() {} };
    };
    const decorations = new BlameDecorations();
    const target = recordingEditor("/blame/original-gutter.txt", [0], 1);
    try {
      decorations.renderGutter(
        target.editor,
        [{ line: 1, revision: "1" }],
        new Map()
      );
      assert.equal(definitions.length, 1);
      const icon = decodeURIComponent(
        definitions[0].gutterIconPath?.toString() ?? ""
      );
      assert.match(icon, /<circle /);
      assert.doesNotMatch(icon, /<rect /);
    } finally {
      decorations.dispose();
      (window as any).createTextEditorDecorationType = original;
    }
  });

  test("renders active-line inline blame with author, date, and revision", () => {
    const definitions: Array<{ after?: { contentText?: string } }> = [];
    const original = window.createTextEditorDecorationType;
    (window as any).createTextEditorDecorationType = (options: unknown) => {
      definitions.push(options as { after?: { contentText?: string } });
      return { dispose() {} };
    };
    const decorations = new BlameDecorations();
    const target = recordingEditor("/blame/active-inline.txt", [0], 1);
    try {
      decorations.renderActive(target.editor, {
        line: 1,
        revision: "42",
        author: "alice@example.com",
        date: "2025-01-02T03:04:05Z"
      });
      assert.equal(definitions.length, 1);
      assert.strictEqual(
        definitions[0].after?.contentText,
        "  alice · 2025/01/02 · r42"
      );
    } finally {
      decorations.dispose();
      (window as any).createTextEditorDecorationType = original;
    }
  });

  test("renders expanded commit panel markdown for right-side hover while keeping left hover concise", () => {
    const line: SvnBlameLine = {
      line: 1,
      revision: "2755",
      author: "wang.fang@fintech.cn",
      date: "2022-09-06T03:44:33.000000Z"
    };
    const logEntry: ISvnLogEntry = {
      revision: "2755",
      author: "wang.fang@fintech.cn",
      date: "2022-09-06T03:44:33.000000Z",
      msg: "feat(auth): harden token check\n\nReviewed-by: alice",
      paths: Array.from({ length: 12 }, (_, index) => ({
        _: `/trunk/src/file-${index}.ts`,
        action: index === 0 ? "A" : "M",
        kind: "file"
      }))
    };

    const loadingMd = activeBlameHoverMarkdown(line, { loading: true });
    assert.match(loadingMd.value, /Loading commit details/);
    assert.strictEqual(loadingMd.supportThemeIcons, true);

    const expandedMd = activeBlameHoverMarkdown(line, {
      log: logEntry,
      workspaceRoot: "/tmp/wc"
    });
    assert.ok(expandedMd.value.includes(mdText("wang.fang@fintech.cn")));
    assert.match(expandedMd.value, /`r2755`/);
    assert.ok(
      expandedMd.value.includes(mdText("feat(auth): harden token check"))
    );
    assert.ok(expandedMd.value.includes(mdText("Reviewed-by: alice")));
    assert.doesNotMatch(expandedMd.value, /Changed Files/);
    assert.match(expandedMd.value, /command:svn\.blame\.copyRevision/);
    assert.match(expandedMd.value, /command:svn\.blame\.openRevisionLog/);
    assert.deepStrictEqual(expandedMd.isTrusted, {
      enabledCommands: ["svn.blame.copyRevision", "svn.blame.openRevisionLog"]
    });

    const leftMd = fileBlameHoverMarkdown(line, logEntry.msg);
    assert.doesNotMatch(leftMd.value, /Changed Files/);
    assert.doesNotMatch(leftMd.value, /command:svn\.blame/);
  });

  test("skips blameLog lookup in BlameSession.select when svn.blame.inline is disabled", async () => {
    let calls = 0;
    const originalGetConfig = workspace.getConfiguration;
    (workspace as any).getConfiguration = () => ({
      get: (key: string) => (key === "blame.inline" ? false : undefined)
    });
    const session = new BlameSession(
      {
        blameLog: async () => {
          calls++;
          return {
            revision: "7",
            author: "alice",
            date: "2025-01-01T00:00:00Z",
            msg: "should not load",
            paths: []
          };
        }
      } as unknown as Repository,
      [{ line: 1, revision: "7", author: "alice" }],
      true,
      false
    );
    const target = editor("/blame/inline-disabled.txt");
    try {
      await session.select(target);
      assert.strictEqual(calls, 0);
    } finally {
      session.dispose();
      (workspace as any).getConfiguration = originalGetConfig;
    }
  });

  test("honors svn.blame.authorSeparator when rendering active and file blame labels", () => {
    const definitions: Array<{ after?: { contentText?: string } }> = [];
    const originalCreate = window.createTextEditorDecorationType;
    const originalGetConfig = workspace.getConfiguration;
    let configuredSeparator = "";
    (window as any).createTextEditorDecorationType = (options: unknown) => {
      definitions.push(options as { after?: { contentText?: string } });
      return { dispose() {} };
    };
    (workspace as any).getConfiguration = () => ({
      get: (key: string) =>
        key === "blame.authorSeparator" ? configuredSeparator : undefined
    });
    const decorations = new BlameDecorations();
    const target = recordingEditor("/blame/author-sep.txt", [0], 1);
    const line: SvnBlameLine = {
      line: 1,
      revision: "42",
      author: "zhang.wei@acme-corp.com",
      date: "2025-01-02T03:04:05Z"
    };
    try {
      decorations.renderActive(target.editor, line);
      assert.strictEqual(
        definitions[0].after?.contentText,
        "  zhang.wei@acme-corp.com · 2025/01/02 · r42"
      );

      configuredSeparator = ".";
      decorations.renderActive(target.editor, line);
      assert.strictEqual(
        definitions[1].after?.contentText,
        "  zhang · 2025/01/02 · r42"
      );

      decorations.renderFileBlame(target.editor, [line], true);
      const leaderCall = target.calls.find(call =>
        call.ranges.some(
          item =>
            typeof (
              item as { renderOptions?: { before?: { contentText?: string } } }
            ).renderOptions?.before?.contentText === "string"
        )
      );
      assert.ok(leaderCall);
      const label = (
        leaderCall.ranges[0] as {
          renderOptions?: { before?: { contentText?: string } };
        }
      ).renderOptions?.before?.contentText;
      assert.ok(label?.startsWith("zhang\u00a0"));
    } finally {
      decorations.dispose();
      (window as any).createTextEditorDecorationType = originalCreate;
      (workspace as any).getConfiguration = originalGetConfig;
    }
  });

  test("applies columnWidth, compactConsecutiveLines, authorBackgroundOpacity, and inline settings", () => {
    const created: Array<{
      options: {
        before?: { width?: string };
        after?: { contentText?: string };
        gutterIconPath?: Uri;
      };
      disposed: boolean;
    }> = [];
    const originalCreate = window.createTextEditorDecorationType;
    const originalGetConfig = workspace.getConfiguration;
    const settings: Record<string, unknown> = {
      "blame.columnWidth": 36,
      "blame.compactConsecutiveLines": true,
      "blame.authorBackgroundOpacity": 0,
      "blame.inline": false
    };
    (window as any).createTextEditorDecorationType = (options: unknown) => {
      const entry = {
        options: options as {
          before?: { width?: string };
          after?: { contentText?: string };
          gutterIconPath?: Uri;
        },
        disposed: false
      };
      created.push(entry);
      return {
        dispose() {
          entry.disposed = true;
        }
      };
    };
    (workspace as any).getConfiguration = () => ({
      get: (key: string, defaultValue?: unknown) =>
        key in settings ? settings[key] : defaultValue
    });
    const decorations = new BlameDecorations();
    const target = recordingEditor("/blame/all-settings.txt", [0, 1], 2);
    const lines: SvnBlameLine[] = [
      {
        line: 1,
        revision: "5",
        author: "alexander.maximilian@core-systems.org",
        date: "2025-01-02T03:04:05Z"
      },
      {
        line: 2,
        revision: "5",
        author: "alexander.maximilian@core-systems.org",
        date: "2025-01-02T03:04:05Z"
      }
    ];
    const colors = new Map([
      ["alexander.maximilian@core-systems.org", "#112233"]
    ]);
    try {
      decorations.renderFileBlame(target.editor, lines, true, colors);
      const columnTypes = created.filter(item => item.options.before);
      assert.equal(columnTypes.length, 2);
      assert.ok(
        columnTypes.every(item => item.options.before?.width === "36ch")
      );

      const rangeItems = target.calls
        .flatMap(call => call.ranges)
        .filter(item => !(item instanceof Range))
        .map(item => {
          const before = (
            item as {
              renderOptions?: {
                before?: { contentText?: string; backgroundColor?: string };
              };
            }
          ).renderOptions?.before;
          return {
            line: item.range!.start.line + 1,
            contentText: before?.contentText,
            backgroundColor: before?.backgroundColor
          };
        });
      rangeItems.sort((a, b) => a.line - b.line);
      assert.equal(rangeItems.length, 2);
      assert.ok(rangeItems[0].contentText?.startsWith("alexander.maximilian"));
      assert.strictEqual(rangeItems[1].contentText, undefined);
      assert.strictEqual(rangeItems[0].backgroundColor, "transparent");
      assert.strictEqual(rangeItems[1].backgroundColor, "transparent");

      // Changing columnWidth disposes old column decoration types and creates new width.
      // Changing authorBackgroundOpacity updates both row background and author gutter opacity.
      assert.ok(created.every(item => !item.options.gutterIconPath));
      settings["blame.columnWidth"] = 20;
      settings["blame.authorBackgroundOpacity"] = 0.55;
      decorations.renderFileBlame(target.editor, lines, true, colors);
      assert.ok(columnTypes.every(item => item.disposed));
      assert.ok(created.some(item => item.options.before?.width === "20ch"));
      const gutterCreated = created.filter(item => item.options.gutterIconPath);
      assert.equal(gutterCreated.length, 1);
      assert.match(
        decodeURIComponent(gutterCreated[0].options.gutterIconPath!.toString()),
        /fill-opacity="0\.55"/
      );

      // Setting opacity back to 0 disposes existing author gutter decorations.
      settings["blame.authorBackgroundOpacity"] = 0;
      decorations.renderFileBlame(target.editor, lines, true, colors);
      assert.equal(gutterCreated[0].disposed, true);

      // inline=false suppresses active-line decoration.
      decorations.renderActive(target.editor, lines[0]);
      assert.ok(created.every(item => !item.options.after));

      settings["blame.inline"] = true;
      decorations.renderActive(target.editor, lines[0]);
      assert.ok(
        created.some(
          item =>
            item.options.after?.contentText ===
            "  alexander.maximilian · 2025/01/02 · r5"
        )
      );
    } finally {
      decorations.dispose();
      (window as any).createTextEditorDecorationType = originalCreate;
      (workspace as any).getConfiguration = originalGetConfig;
    }
  });

  test("tracks gutter revisions per editor", () => {
    const first = recordingEditor("/blame/shared.txt", [0]);
    const second = recordingEditor("/blame/shared.txt", [0]);
    const decorations = new BlameDecorations();
    try {
      const lines: SvnBlameLine[] = [
        { line: 1, revision: "1" },
        { line: 2, revision: "2" }
      ];
      decorations.renderGutter(first.editor, lines, new Map());
      decorations.renderGutter(second.editor, lines, new Map());

      (second.editor as any).visibleRanges = [new Range(2, 0, 2, 1)];
      decorations.renderGutter(
        second.editor,
        [{ line: 3, revision: "3" }],
        new Map()
      );

      (first.editor as any).visibleRanges = [new Range(3, 0, 3, 1)];
      decorations.renderGutter(
        first.editor,
        [{ line: 4, revision: "4" }],
        new Map()
      );

      const nonEmpty = [...first.current.values()].filter(
        ranges => ranges.length > 0
      );
      assert.equal(nonEmpty.length, 1);
      assert.equal(nonEmpty[0].length, 1);
    } finally {
      decorations.dispose();
    }
  });

  test("skips viewport file blame rendering without visible ranges", () => {
    const session = new BlameSession({} as Repository, [], true, false);
    (session as any).revisions = new Set(
      Array.from({ length: 2001 }, (_, index) => String(index))
    );
    const target = recordingEditor("/blame/empty-viewport.txt", [], 10001);
    let renders = 0;
    (session as any).decorations = {
      renderFileBlame() {
        renders++;
      },
      clearFileBlame() {},
      clearAuthorGutter() {},
      renderGutter() {},
      clearActive() {},
      renderActive() {},
      dispose() {}
    };
    try {
      session.renderFileBlame(target.editor);
      assert.equal(renders, 0);
    } finally {
      session.dispose();
    }
  });

  test("uses viewport mode for large files with few unique revisions", () => {
    const lineCount = 15001;
    const lines: SvnBlameLine[] = Array.from({ length: lineCount }, (_, i) => ({
      line: i + 1,
      revision: String((i % 50) + 1),
      author: i % 2 === 0 ? "alice" : "bob"
    }));
    const session = new BlameSession({} as Repository, lines, true, false);
    const { editor: target, calls } = recordingEditor(
      "/blame/large-low-rev.txt",
      [],
      lineCount
    );
    (target as any).visibleRanges = [new Range(5000, 0, 5049, 1)];

    try {
      assert.strictEqual(session.uniqueRevisionCount, 50);
      session.renderFileBlame(target);

      const columnLines = calls
        .flatMap(call => call.ranges)
        .filter(item => !(item instanceof Range))
        .map(item => item.range!.start.line);
      assert.strictEqual(columnLines.length, 1050);
      assert.strictEqual(Math.min(...columnLines), 4500);
      assert.strictEqual(Math.max(...columnLines), 5549);
    } finally {
      session.dispose();
    }
  });

  test("renders only bounded slices for folded disjoint visible ranges", () => {
    const lineCount = 10051;
    const lines: SvnBlameLine[] = Array.from({ length: lineCount }, (_, i) => ({
      line: i + 1,
      revision: "1",
      author: i % 2 === 0 ? "alice" : "bob"
    }));
    const foldedRanges: Range[] = [new Range(0, 0, 0, 1)];
    for (let start = 499; start <= 9999; start += 500) {
      foldedRanges.push(new Range(start, 0, start + 1, 1));
    }
    assert.strictEqual(foldedRanges.length, 21);

    const session = new BlameSession({} as Repository, lines, true, false);
    const { editor: target, calls } = recordingEditor(
      "/blame/folded-large.txt",
      [],
      lineCount
    );
    (target as any).visibleRanges = foldedRanges;

    try {
      session.renderFileBlame(target);

      const columnItems = calls
        .flatMap(call => call.ranges)
        .filter(item => !(item instanceof Range));
      const renderedLines = columnItems.map(item => item.range!.start.line);
      // [0..0] (1) + 19 * [499..500] (38) + [9999..10050] (52) = 91 lines
      assert.strictEqual(renderedLines.length, 91);
      assert.strictEqual(renderedLines.includes(250), false);
      assert.strictEqual(renderedLines.includes(5250), false);

      const gutterLines = calls
        .flatMap(call => call.ranges)
        .filter(item => item instanceof Range)
        .map(item => item.start.line);
      assert.strictEqual(gutterLines.length, 91);
      assert.strictEqual(gutterLines.includes(250), false);

      // Re-rendering with the same covered folded ranges is a no-op.
      const callsAfterFirst = calls.length;
      session.renderFileBlame(target);
      assert.strictEqual(calls.length, callsAfterFirst);

      // Unfolding a hidden block triggers an immediate refresh.
      (target as any).visibleRanges = [
        new Range(0, 0, 0, 1),
        new Range(499, 0, 520, 1),
        ...foldedRanges.slice(2)
      ];
      session.renderFileBlame(target);
      assert.ok(calls.length > callsAfterFirst);
      const refreshedColumnLines = calls
        .slice(callsAfterFirst)
        .flatMap(call => call.ranges)
        .filter(item => !(item instanceof Range))
        .map(item => item.range!.start.line);
      assert.strictEqual(refreshedColumnLines.includes(510), true);
      assert.strictEqual(refreshedColumnLines.includes(250), false);
    } finally {
      session.dispose();
    }
  });

  test("renders author color gutter accurately over sliced ranges", () => {
    const { editor: target, current } = recordingEditor(
      "/blame/author-gutter-sliced.txt",
      [0],
      2000
    );
    const decorations = new BlameDecorations();
    const lines: SvnBlameLine[] = [
      { line: 1, revision: "1", author: "alice" },
      { line: 200, revision: "2", author: "bob" },
      { line: 500, revision: "3", author: "alice" },
      { line: 501, revision: "4", author: "carol" },
      { line: 1500, revision: "5", author: "bob" }
    ];
    const colors = new Map([
      ["alice", "#112233"],
      ["bob", "#445566"],
      ["carol", "#778899"]
    ]);

    const activeLines = () =>
      [...current.values()]
        .flat()
        .filter(item => item instanceof Range)
        .map(item => item.start.line + 1)
        .sort((a, b) => a - b);

    try {
      decorations.renderAuthorColorGutter(target, lines, colors, [
        { from: 0, to: 0 },
        { from: 499, to: 500 }
      ]);
      assert.deepStrictEqual(activeLines(), [1, 500, 501]);

      // Scrolling to a single range clears previously active colors outside it.
      decorations.renderAuthorColorGutter(target, lines, colors, {
        from: 1490,
        to: 1510
      });
      assert.deepStrictEqual(activeLines(), [1500]);
    } finally {
      decorations.dispose();
    }
  });

  test("pools follower renderOptions by background color in file blame", () => {
    const { editor: target, calls } = recordingEditor(
      "/blame/follower-pooling.txt",
      [0],
      6
    );
    const originalGetConfiguration = workspace.getConfiguration;
    (workspace as any).getConfiguration = () => ({
      get: (key: string, defaultValue?: unknown) =>
        key === "blame.compactConsecutiveLines" ? true : defaultValue
    });
    const decorations = new BlameDecorations();
    try {
      decorations.renderFileBlame(
        target,
        [
          { line: 1, revision: "1", author: "alice" },
          { line: 2, revision: "1", author: "alice" },
          { line: 3, revision: "1", author: "alice" },
          { line: 5, revision: "2", author: "bob" },
          { line: 6, revision: "2", author: "bob" }
        ],
        true,
        new Map([
          ["alice", "#112233"],
          ["bob", "#445566"]
        ])
      );

      // Followers are set on the compact decoration type (second setDecorations call).
      const followerItems = calls[1].ranges;
      const byLine = new Map(
        followerItems.map(item => [
          item.range!.start.line + 1,
          item.renderOptions
        ])
      );
      // Lines 2 and 3 are both alice followers -> share identical renderOptions reference.
      assert.ok(byLine.get(2));
      assert.strictEqual(byLine.get(2), byLine.get(3));
      // Line 4 (placeholder) and line 6 (bob follower) have distinct background colors.
      assert.notStrictEqual(byLine.get(2), byLine.get(4));
      assert.notStrictEqual(byLine.get(2), byLine.get(6));
    } finally {
      (workspace as any).getConfiguration = originalGetConfiguration;
      decorations.dispose();
    }
  });

  test("skips gutter rendering while file blame is enabled and restores it when disabled", () => {
    const session = new BlameSession(
      {} as Repository,
      [{ line: 1, revision: "-" }],
      true,
      false
    );
    const target = recordingEditor("/blame/file-blame-no-gutter.txt", [0], 1);
    const events: string[] = [];
    (session as any).decorations = {
      renderFileBlame() {
        events.push("renderFileBlame");
      },
      clearFileBlame() {
        events.push("clearFileBlame");
      },
      clearAuthorGutter() {},
      renderGutter() {
        events.push("renderGutter");
      },
      clearGutter() {
        events.push("clearGutter");
      },
      clearActive() {},
      renderActive() {},
      dispose() {}
    };
    try {
      session.render(target.editor);
      session.renderGutter(target.editor);
      assert.deepStrictEqual(events, ["renderFileBlame"]);

      session.setFileBlameEnabled(target.editor, false);
      assert.deepStrictEqual(events, ["renderFileBlame", "clearFileBlame"]);

      session.setBlameEnabled(target.editor, true);
      assert.deepStrictEqual(events, [
        "renderFileBlame",
        "clearFileBlame",
        "renderGutter"
      ]);

      session.setFileBlameEnabled(target.editor, true);
      assert.deepStrictEqual(events, [
        "renderFileBlame",
        "clearFileBlame",
        "renderGutter",
        "clearGutter",
        "renderFileBlame"
      ]);

      session.setFileBlameEnabled(target.editor, false);
      assert.deepStrictEqual(events, [
        "renderFileBlame",
        "clearFileBlame",
        "renderGutter",
        "clearGutter",
        "renderFileBlame",
        "clearFileBlame",
        "renderGutter"
      ]);
    } finally {
      session.dispose();
    }
  });

  test("refreshes selection while either blame mode is enabled", () => {
    const session = new BlameSession(
      {} as Repository,
      [{ line: 1, revision: "-" }],
      false,
      false
    );
    const target = recordingEditor("/blame/selection.txt", [0], 1);
    let selections = 0;
    (session as any).decorations = {
      renderFileBlame() {},
      clearFileBlame() {},
      clearAuthorGutter() {},
      renderGutter() {},
      clearGutter() {},
      clearActive() {},
      renderActive() {},
      dispose() {}
    };
    (session as any).select = async () => {
      selections++;
    };
    try {
      session.setBlameEnabled(target.editor, true);
      assert.equal(selections, 1);

      session.setFileBlameEnabled(target.editor, true);
      assert.equal(selections, 2);

      session.setBlameEnabled(target.editor, false);
      assert.equal(selections, 3);

      session.setFileBlameEnabled(target.editor, false);
      assert.equal(selections, 3);

      session.setFileBlameEnabled(target.editor, true);
      assert.equal(selections, 4);
    } finally {
      session.dispose();
    }
  });

  test("renders the selected line annotation while file blame is enabled", async () => {
    const session = new BlameSession(
      {} as Repository,
      [{ line: 1, revision: "-" }],
      true,
      false
    );
    const target = recordingEditor("/blame/file-selection.txt", [0], 1);
    let activeRenders = 0;
    (session as any).decorations = {
      renderFileBlame() {},
      clearFileBlame() {},
      clearAuthorGutter() {},
      renderGutter() {},
      clearGutter() {},
      clearActive() {},
      renderActive() {
        activeRenders++;
      },
      dispose() {}
    };
    try {
      await session.select(target.editor);
      assert.equal(activeRenders, 1);
    } finally {
      session.dispose();
    }
  });

  test("keeps the column hidden across renders and resets it when file blame is re-enabled", () => {
    const session = new BlameSession(
      {} as Repository,
      [{ line: 1, revision: "-", author: "alice" }],
      true,
      false
    );
    const target = recordingEditor("/blame/hidden-column.txt", [0], 1).editor;
    const renderColumnValues: boolean[] = [];
    (session as any).decorations = {
      clearFileBlameColumn() {},
      clearFileBlame() {},
      clearAuthorGutter() {},
      clearGutter() {},
      clearActive() {},
      renderFileBlame(...args: any[]) {
        renderColumnValues.push(Boolean(args[4]));
      },
      renderGutter() {},
      renderActive() {},
      dispose() {}
    };
    try {
      assert.ok(session.getFileBlameHover(target.document, new Position(0, 0)));
      session.toggleFileBlameColumn(target);
      assert.strictEqual(
        session.getFileBlameHover(target.document, new Position(0, 0)),
        undefined
      );

      session.renderFileBlame(target);
      assert.deepStrictEqual(renderColumnValues, [false]);

      session.setFileBlameEnabled(target, false);
      session.setFileBlameEnabled(target, true);
      assert.equal(renderColumnValues[renderColumnValues.length - 1], true);
      assert.ok(session.getFileBlameHover(target.document, new Position(0, 0)));
    } finally {
      session.dispose();
    }
  });

  test("toggles the file blame column without clearing author gutter or selection", () => {
    const session = new BlameSession(
      {} as Repository,
      [{ line: 1, revision: "-", author: "alice" }],
      true,
      false
    );
    const target = recordingEditor("/blame/toggled-column.txt", [0], 1).editor;
    const events: string[] = [];
    const renderColumnValues: boolean[] = [];
    (session as any).decorations = {
      clearFileBlameColumn() {
        events.push("clearFileBlameColumn");
      },
      clearFileBlame() {
        events.push("clearFileBlame");
      },
      clearAuthorGutter() {
        events.push("clearAuthorGutter");
      },
      clearGutter() {
        events.push("clearGutter");
      },
      clearActive() {
        events.push("clearActive");
      },
      renderFileBlame(...args: any[]) {
        renderColumnValues.push(Boolean(args[4]));
      },
      renderGutter() {},
      renderActive() {},
      dispose() {}
    };
    try {
      session.renderFileBlame(target);
      session.toggleFileBlameColumn(target);
      assert.strictEqual(
        session.getFileBlameHover(target.document, new Position(0, 0)),
        undefined
      );
      session.toggleFileBlameColumn(target);

      assert.deepStrictEqual(renderColumnValues, [true, true]);
      assert.deepStrictEqual(events, ["clearFileBlameColumn"]);
      assert.ok(session.getFileBlameHover(target.document, new Position(0, 0)));
    } finally {
      session.dispose();
    }
  });

  test("ignores toggling the file blame column when file blame is disabled", () => {
    const session = new BlameSession(
      {} as Repository,
      [{ line: 1, revision: "-", author: "alice" }],
      false,
      true
    );
    const target = recordingEditor("/blame/toggle-disabled.txt", [0], 1).editor;
    let clears = 0;
    let renders = 0;
    (session as any).decorations = {
      clearFileBlameColumn() {
        clears++;
      },
      clearFileBlame() {},
      clearAuthorGutter() {},
      clearGutter() {},
      clearActive() {},
      renderFileBlame() {
        renders++;
      },
      renderGutter() {},
      renderActive() {},
      dispose() {}
    };
    try {
      session.toggleFileBlameColumn(target);
      assert.equal(clears, 0);
      assert.equal(renders, 0);
    } finally {
      session.dispose();
    }
  });

  const mdText = (value: string) =>
    new MarkdownString().appendText(value).value;

  test("renders right-side inline blame hover with revision, author, date, and fetched commit log", async () => {
    const log = deferred<ISvnLogEntry | undefined>();
    const session = new BlameSession(
      {
        blameLog: () => log.promise
      } as unknown as Repository,
      [
        {
          line: 1,
          revision: "42",
          author: "alice",
          date: "2025-01-01T00:00:00Z"
        }
      ],
      false,
      true
    );
    const target = recordingEditor("/blame/active-hover-log.txt", [0], 1);
    const dateText = new Date("2025-01-01T00:00:00Z").toLocaleString();
    const hoverValues = () =>
      target.calls
        .flatMap(call => call.ranges)
        .map(item => (item as { hoverMessage?: MarkdownString }).hoverMessage)
        .filter((msg): msg is MarkdownString => msg instanceof MarkdownString)
        .map(msg => msg.value);

    try {
      const pending = session.select(target.editor);
      assert.ok(hoverValues().length >= 1);
      const initialHover = hoverValues()[hoverValues().length - 1];
      assert.ok(initialHover.includes(mdText("r42")));
      assert.ok(initialHover.includes(mdText("alice")));
      assert.ok(initialHover.includes(mdText(dateText)));
      assert.strictEqual(initialHover.includes(mdText("Fix crash")), false);

      log.resolve({
        revision: "42",
        author: "alice",
        date: "2025-01-01T00:00:00Z",
        msg: "Fix crash\r\n\r\nKeep multiline body\r\nsecond line\r\n",
        paths: []
      });
      await pending;

      const updatedHover = hoverValues()[hoverValues().length - 1];
      assert.ok(updatedHover.includes(mdText("r42")));
      assert.ok(updatedHover.includes(mdText("alice")));
      assert.ok(updatedHover.includes(mdText(dateText)));
      assert.ok(updatedHover.includes(mdText("Fix crash")));
      assert.ok(updatedHover.includes(mdText("Keep multiline body")));
      assert.ok(updatedHover.includes(mdText("second line")));
      assert.strictEqual(updatedHover.includes("\r"), false);
    } finally {
      session.dispose();
    }
  });

  test("omits empty and whitespace-only commit messages in blame hovers", () => {
    const line: SvnBlameLine = {
      line: 1,
      revision: "42",
      author: "alice",
      date: "2025-01-01T00:00:00Z"
    };
    const inlineWithoutLog = blameHoverMarkdown(line).value;
    assert.strictEqual(blameHoverMarkdown(line, "").value, inlineWithoutLog);
    assert.strictEqual(
      blameHoverMarkdown(line, "   \r\n\t  ").value,
      inlineWithoutLog
    );

    const columnWithoutLog = fileBlameHoverMarkdown(line).value;
    assert.strictEqual(
      fileBlameHoverMarkdown(line, "").value,
      columnWithoutLog
    );
    assert.strictEqual(
      fileBlameHoverMarkdown(line, "   \r\n\t  ").value,
      columnWithoutLog
    );

    const multilineInline = blameHoverMarkdown(
      line,
      "Line 1\r\nLine 2\r\n"
    ).value;
    assert.ok(multilineInline.includes(mdText("Line 1\nLine 2")));
    assert.strictEqual(multilineInline.includes("\r"), false);
  });

  test("lazy-fetches svn log on left-side file blame hover for any line and caches result", async () => {
    const requestedRevisions: string[] = [];
    const session = new BlameSession(
      {
        blameLog: async (_file: string, revision: string) => {
          requestedRevisions.push(revision);
          return {
            revision,
            author: "bob",
            date: "2025-02-03T04:05:06Z",
            msg: `Commit log for r${revision}\nSecond line`,
            paths: []
          };
        }
      } as unknown as Repository,
      [
        {
          line: 1,
          revision: "10",
          author: "alice",
          date: "2025-01-01T00:00:00Z"
        },
        {
          line: 2,
          revision: "20",
          author: "bob",
          date: "2025-02-03T04:05:06Z"
        },
        {
          line: 3,
          revision: "-",
          author: "local"
        }
      ],
      true,
      false
    );
    const target = recordingEditor("/blame/column-hover-lazy.txt", [0], 3);
    try {
      // Hover line 2 (not selected line 1)
      const hoverPromise = session.getFileBlameHover(
        target.editor.document,
        new Position(1, 0)
      );
      assert.ok(hoverPromise instanceof Promise);
      const hover = await hoverPromise;
      assert.ok(hover instanceof Hover);
      const content = (hover.contents[0] as MarkdownString).value;
      assert.ok(content.includes("bob"));
      assert.ok(content.includes("`r20`"));
      assert.ok(content.includes(mdText("Commit log for r20\nSecond line")));
      assert.deepStrictEqual(requestedRevisions, ["20"]);

      // Second hover on cached revision returns synchronously without refetching
      const cached = session.getFileBlameHover(
        target.editor.document,
        new Position(1, 0)
      );
      assert.ok(cached instanceof Hover);
      assert.ok(
        (cached.contents[0] as MarkdownString).value.includes(
          mdText("Commit log for r20\nSecond line")
        )
      );
      assert.deepStrictEqual(requestedRevisions, ["20"]);

      // Non-numeric revision ("-") returns synchronously without invoking blameLog
      const localHover = session.getFileBlameHover(
        target.editor.document,
        new Position(2, 0)
      );
      assert.ok(localHover instanceof Hover);
      assert.ok(
        (localHover.contents[0] as MarkdownString).value.includes("`local`")
      );
      assert.deepStrictEqual(requestedRevisions, ["20"]);
    } finally {
      session.dispose();
    }
  });

  test("caches empty commit messages on hover so subsequent hovers do not refetch", async () => {
    let calls = 0;
    const session = new BlameSession(
      {
        blameLog: async () => {
          calls++;
          return {
            revision: "15",
            author: "alice",
            date: "2025-01-01T00:00:00Z",
            msg: "   \n  ",
            paths: []
          };
        }
      } as unknown as Repository,
      [
        {
          line: 1,
          revision: "15",
          author: "alice",
          date: "2025-01-01T00:00:00Z"
        }
      ],
      true,
      false
    );
    const target = recordingEditor("/blame/column-hover-empty.txt", [0], 1);
    try {
      const first = await session.getFileBlameHover(
        target.editor.document,
        new Position(0, 0)
      );
      assert.ok(first instanceof Hover);
      assert.strictEqual(
        (first.contents[0] as MarkdownString).value,
        fileBlameHoverMarkdown({
          line: 1,
          revision: "15",
          author: "alice",
          date: "2025-01-01T00:00:00Z"
        }).value
      );
      assert.strictEqual(calls, 1);

      const second = session.getFileBlameHover(
        target.editor.document,
        new Position(0, 0)
      );
      assert.ok(second instanceof Hover);
      assert.strictEqual(calls, 1);
    } finally {
      session.dispose();
    }
  });

  test("deduplicates concurrent blameLog requests and isolates cancellation between hover and select", async () => {
    const log7 = deferred<ISvnLogEntry | undefined>();
    const log8 = deferred<ISvnLogEntry | undefined>();
    const calls: Array<{ revision: string; signal: AbortSignal }> = [];
    const session = new BlameSession(
      {
        blameLog: (_file: string, revision: string, signal: AbortSignal) => {
          calls.push({ revision, signal });
          return revision === "7" ? log7.promise : log8.promise;
        }
      } as unknown as Repository,
      [
        { line: 1, revision: "7", author: "alice" },
        { line: 2, revision: "8", author: "bob" }
      ],
      true,
      true
    );
    const rendered: Array<[string, string | undefined]> = [];
    (session as any).decorations = {
      clearActive() {},
      clearFileBlame() {},
      clearAuthorGutter() {},
      renderGutter() {},
      dispose() {},
      renderActive: (
        _target: TextEditor,
        blame: SvnBlameLine,
        log?: ISvnLogEntry | string
      ) => {
        rendered.push([
          blame.revision,
          typeof log === "string" ? log : log?.msg
        ]);
      }
    };
    const target = recordingEditor("/blame/dedupe-cancel.txt", [0, 1], 2);
    const hoverToken1 = new CancellationTokenSource();
    const hoverToken2 = new CancellationTokenSource();

    try {
      // 1. select() and hover on rev 7 share one request; cancelling hover does not abort select()
      const select7 = session.select(target.editor);
      const hover7 = session.getFileBlameHover(
        target.editor.document,
        new Position(0, 0),
        hoverToken1.token
      );
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0].revision, "7");
      assert.strictEqual(calls[0].signal.aborted, false);

      hoverToken1.cancel();
      const cancelledHover = await hover7;
      assert.ok(cancelledHover instanceof Hover);
      assert.strictEqual(
        (cancelledHover.contents[0] as MarkdownString).value.includes(
          mdText("Shared rev 7")
        ),
        false
      );
      // select() is still waiting, so underlying request stays active
      assert.strictEqual(calls[0].signal.aborted, false);

      log7.resolve({
        revision: "7",
        author: "alice",
        date: "",
        msg: "Shared rev 7",
        paths: []
      });
      await select7;
      assert.deepStrictEqual(
        rendered.filter(([, message]) => message),
        [["7", "Shared rev 7"]]
      );

      // 2. hover and select() on rev 8 share one request; moving selection away does not abort hover
      (target.editor.selection as any).active = new Position(1, 0);
      const select8 = session.select(target.editor);
      const hover8 = session.getFileBlameHover(
        target.editor.document,
        new Position(1, 0),
        hoverToken2.token
      );
      assert.strictEqual(calls.length, 2);
      assert.strictEqual(calls[1].revision, "8");
      assert.strictEqual(calls[1].signal.aborted, false);

      // Move selection back to rev 7 (cached)
      (target.editor.selection as any).active = new Position(0, 0);
      await session.select(target.editor);
      // Hover is still waiting on rev 8, so rev 8 request must NOT be aborted
      assert.strictEqual(calls[1].signal.aborted, false);

      log8.resolve({
        revision: "8",
        author: "bob",
        date: "",
        msg: "Hover survived selection change",
        paths: []
      });
      const resolvedHover8 = await hover8;
      await select8;
      assert.ok(resolvedHover8 instanceof Hover);
      assert.ok(
        (resolvedHover8.contents[0] as MarkdownString).value.includes(
          mdText("Hover survived selection change")
        )
      );
    } finally {
      hoverToken1.dispose();
      hoverToken2.dispose();
      session.dispose();
    }
  });

  test("aborts blameLog when sole hover is cancelled and cleans up token listeners", async () => {
    const pending = deferred<ISvnLogEntry | undefined>();
    let signal!: AbortSignal;
    let blameCalls = 0;
    const session = new BlameSession(
      {
        blameLog: (_file: string, _revision: string, abort: AbortSignal) => {
          blameCalls++;
          signal = abort;
          return pending.promise;
        }
      } as unknown as Repository,
      [
        {
          line: 1,
          revision: "33",
          author: "alice",
          date: "2025-03-04T05:06:07Z"
        }
      ],
      true,
      false
    );
    const target = recordingEditor("/blame/hover-cancel.txt", [0], 1);
    let listenerDisposed = false;
    let cancelCallback: ((e: unknown) => unknown) | undefined;
    let cancelled = false;
    const token: CancellationToken = {
      get isCancellationRequested() {
        return cancelled;
      },
      onCancellationRequested: (listener: (e: unknown) => unknown) => {
        cancelCallback = listener;
        return new Disposable(() => {
          listenerDisposed = true;
          cancelCallback = undefined;
        });
      }
    };

    try {
      const hoverPromise = session.getFileBlameHover(
        target.editor.document,
        new Position(0, 0),
        token
      );
      assert.strictEqual(blameCalls, 1);
      assert.strictEqual(signal.aborted, false);

      cancelled = true;
      cancelCallback?.(undefined);
      const fallback = await hoverPromise;

      assert.strictEqual(signal.aborted, true);
      assert.strictEqual(listenerDisposed, true);
      assert.ok(fallback instanceof Hover);
      const text = (fallback.contents[0] as MarkdownString).value;
      assert.ok(text.includes("alice"));
      assert.ok(text.includes("`r33`"));

      // Pre-cancelled token returns fallback immediately without invoking blameLog
      const preCancelled = session.getFileBlameHover(
        target.editor.document,
        new Position(0, 0),
        token
      );
      assert.ok(preCancelled instanceof Hover);
      assert.strictEqual(blameCalls, 1);

      pending.resolve(undefined);
    } finally {
      session.dispose();
    }
  });

  test("falls back on blameLog error without caching the failure", async () => {
    let calls = 0;
    const session = new BlameSession(
      {
        blameLog: async () => {
          calls++;
          if (calls === 1) {
            throw new Error("svn network unavailable");
          }
          return {
            revision: "99",
            author: "alice",
            date: "2025-01-01T00:00:00Z",
            msg: "Recovered commit log",
            paths: []
          };
        }
      } as unknown as Repository,
      [
        {
          line: 1,
          revision: "99",
          author: "alice",
          date: "2025-01-01T00:00:00Z"
        }
      ],
      true,
      false
    );
    const target = recordingEditor("/blame/hover-error.txt", [0], 1);
    try {
      const failedHover = await session.getFileBlameHover(
        target.editor.document,
        new Position(0, 0)
      );
      assert.ok(failedHover instanceof Hover);
      const failedText = (failedHover.contents[0] as MarkdownString).value;
      assert.ok(failedText.includes("alice"));
      assert.ok(failedText.includes("`r99`"));
      assert.strictEqual(
        failedText.includes(mdText("Recovered commit log")),
        false
      );

      const retriedHover = await session.getFileBlameHover(
        target.editor.document,
        new Position(0, 0)
      );
      assert.ok(retriedHover instanceof Hover);
      assert.ok(
        (retriedHover.contents[0] as MarkdownString).value.includes(
          mdText("Recovered commit log")
        )
      );
      assert.strictEqual(calls, 2);
    } finally {
      session.dispose();
    }
  });

  test("aborts in-flight hover lookup and settles to undefined on session disposal", async () => {
    const pending = deferred<ISvnLogEntry | undefined>();
    let signal!: AbortSignal;
    let listenerDisposed = false;
    const session = new BlameSession(
      {
        blameLog: (_file: string, _revision: string, abort: AbortSignal) => {
          signal = abort;
          return pending.promise;
        }
      } as unknown as Repository,
      [{ line: 1, revision: "55", author: "alice" }],
      true,
      false
    );
    const target = recordingEditor("/blame/hover-dispose.txt", [0], 1);
    const token: CancellationToken = {
      isCancellationRequested: false,
      onCancellationRequested: () =>
        new Disposable(() => {
          listenerDisposed = true;
        })
    };

    try {
      const hoverPromise = session.getFileBlameHover(
        target.editor.document,
        new Position(0, 0),
        token
      );
      session.dispose();
      const result = await hoverPromise;
      assert.strictEqual(signal.aborted, true);
      assert.strictEqual(listenerDisposed, true);
      assert.strictEqual(result, undefined);
      pending.resolve(undefined);
    } finally {
      session.dispose();
    }
  });

  suite("Controller lifecycle", () => {
    const restores: Array<() => void> = [];
    const opened = new EventEmitter<Repository>();
    const closed = new EventEmitter<Repository>();
    const listeners = new Map<string, (event: any) => void>();
    const commandHandlers = new Map<string, (...args: any[]) => unknown>();
    const informationMessages: string[] = [];
    let hoverProvider: HoverProvider | undefined;
    let controller: BlameController;
    let active: TextEditor | undefined;
    let visibleEditors: TextEditor[] = [];
    let lookup: (
      uri: Uri
    ) => ReturnType<SourceControlManager["getRepositoryFromUri"]>;
    const toggleBlame = () => controller.toggleActive();
    const waitForReplacementSession = async (
      file: string,
      previous: BlameSession
    ): Promise<BlameSession> => {
      let current = (controller as any).sessions.get(file) as
        BlameSession | undefined;
      for (let index = 0; index < 20; index++) {
        if (current && current !== previous) return current;
        await new Promise(resolve => setImmediate(resolve));
        current = (controller as any).sessions.get(file) as
          BlameSession | undefined;
      }
      assert.ok(current);
      assert.notStrictEqual(current, previous);
      return current;
    };

    function stub(object: any, key: string, value: unknown) {
      const original = object[key];
      object[key] = value;
      restores.push(() => {
        object[key] = original;
      });
    }

    setup(() => {
      active = undefined;
      visibleEditors = [];
      lookup = async () => null;
      commandHandlers.clear();
      informationMessages.length = 0;
      hoverProvider = undefined;
      stub(
        languages,
        "registerHoverProvider",
        (_selector: unknown, provider: HoverProvider) => {
          hoverProvider = provider;
          return new Disposable(() => {
            if (hoverProvider === provider) {
              hoverProvider = undefined;
            }
          });
        }
      );
      stub(
        commands,
        "registerCommand",
        (name: string, handler: (...args: any[]) => unknown) => {
          commandHandlers.set(name, handler);
          return new Disposable(() => commandHandlers.delete(name));
        }
      );
      const descriptor = Object.getOwnPropertyDescriptor(
        window,
        "activeTextEditor"
      )!;
      Object.defineProperty(window, "activeTextEditor", {
        configurable: true,
        get: () => active
      });
      restores.push(() =>
        Object.defineProperty(window, "activeTextEditor", descriptor)
      );
      const visibleDescriptor = Object.getOwnPropertyDescriptor(
        window,
        "visibleTextEditors"
      )!;
      Object.defineProperty(window, "visibleTextEditors", {
        configurable: true,
        get: () => visibleEditors
      });
      restores.push(() =>
        Object.defineProperty(window, "visibleTextEditors", visibleDescriptor)
      );
      stub(workspace, "getConfiguration", () => ({
        get: (key: string) => key === "blame.auto"
      }));
      stub(window, "showInformationMessage", (message: string) => {
        informationMessages.push(message);
        return Promise.resolve(undefined);
      });
      for (const [object, keys] of [
        [
          window,
          [
            "onDidChangeActiveTextEditor",
            "onDidChangeVisibleTextEditors",
            "onDidChangeTextEditorSelection",
            "onDidChangeTextEditorVisibleRanges"
          ]
        ],
        [
          workspace,
          [
            "onDidChangeTextDocument",
            "onDidSaveTextDocument",
            "onDidChangeConfiguration",
            "onDidCloseTextDocument"
          ]
        ]
      ] as const) {
        for (const key of keys)
          stub(object, key, (listener: (event: any) => void) => {
            listeners.set(key, listener);
            return new Disposable(() => listeners.delete(key));
          });
      }
      controller = new BlameController({
        onDidOpenRepository: opened.event,
        onDidCloseRepository: closed.event,
        getRepositoryFromUri: (uri: Uri) => lookup(uri)
      } as SourceControlManager);
    });

    teardown(() => {
      controller?.dispose();
      restores
        .splice(0)
        .reverse()
        .forEach(restore => restore());
      listeners.clear();
    });

    suiteTeardown(() => {
      opened.dispose();
      closed.dispose();
    });

    test("revalidates an unversioned active file after initial status on reopen", async () => {
      const status = deferred<void>();
      let pending = true;
      let calls = 0;
      let lookups = 0;
      const repository = {
        get isInitialStatusPending() {
          return pending;
        },
        initialStatusSettled: status.promise,
        getResourceFromFile: () => undefined,
        blame: async () => {
          calls++;
          return [];
        }
      } as unknown as Repository;
      lookup = async () => {
        lookups++;
        return pending ? { repository } : null;
      };
      active = editor("/blame/unversioned.txt");
      opened.fire(repository);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(lookups, 1);
      assert.equal(calls, 0);
      pending = false;
      status.resolve();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(lookups, 2);
      assert.equal(calls, 0);
      assert.equal((controller as any).pendingBlame.size, 0);
    });

    test("restarts auto-blame for the active file after repository reopen", async () => {
      let calls = 0;
      const repository = {
        getResourceFromFile: () => undefined,
        blame: async () => {
          calls++;
          return [];
        }
      } as unknown as Repository;
      lookup = async () => ({ repository });
      active = editor("/blame/versioned.txt");
      opened.fire(repository);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(calls, 1);
      closed.fire(repository);
      opened.fire(repository);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(calls, 2);
    });

    test("does not register removed blame toggle commands", () => {
      assert.equal(commandHandlers.has("svn.blame.toggle"), false);
      assert.equal(
        commandHandlers.has("svn.blame.restoreFileBlameColumn"),
        false
      );
    });

    test("toggles the active editor's file blame column", () => {
      const target = fullEditor("/blame/toggle-column-command.txt");
      const toggled: TextEditor[] = [];
      (controller as any).sessions.set(target.document.uri.fsPath, {
        toggleFileBlameColumn(editor: TextEditor) {
          toggled.push(editor);
        },
        dispose() {}
      });
      active = target;

      (commandHandlers.get("svn.blame.toggleFileBlameColumn") as () => void)();

      assert.deepStrictEqual(toggled, [target]);
    });

    test("routes the gutter menu command to the clicked editor", () => {
      const activeTarget = fullEditor("/blame/active-column.txt");
      const clickedTarget = fullEditor("/blame/clicked-column.txt");
      const toggled: TextEditor[] = [];
      (controller as any).sessions.set(clickedTarget.document.uri.fsPath, {
        toggleFileBlameColumn(editor: TextEditor) {
          toggled.push(editor);
        },
        dispose() {}
      });
      active = activeTarget;
      visibleEditors = [activeTarget, clickedTarget];

      (
        commandHandlers.get("svn.blame.toggleFileBlameColumn") as (arg: {
          uri: Uri;
        }) => void
      )({ uri: clickedTarget.document.uri });

      assert.deepStrictEqual(toggled, [clickedTarget]);
    });

    test("renders the column toggle in sibling editors of the same document", () => {
      const first = fullEditor("/blame/shared-column.txt");
      const second = fullEditor("/blame/shared-column.txt");
      const events: string[] = [];
      (controller as any).sessions.set(first.document.uri.fsPath, {
        toggleFileBlameColumn(editor: TextEditor) {
          events.push(editor === first ? "toggle-first" : "toggle-other");
        },
        renderFileBlame(editor: TextEditor) {
          events.push(editor === second ? "render-second" : "render-first");
        },
        dispose() {}
      });
      active = first;
      visibleEditors = [first, second];

      (commandHandlers.get("svn.blame.toggleFileBlameColumn") as () => void)();

      assert.deepStrictEqual(events, ["toggle-first", "render-second"]);
    });

    test("ignores toggle file blame column for non-file editors", () => {
      let toggled = 0;
      const target = {
        document: {
          uri: Uri.parse("untitled:toggle-file-blame-column")
        }
      } as unknown as TextEditor;
      (controller as any).sessions.set(target.document.uri.fsPath, {
        toggleFileBlameColumn() {
          toggled++;
        },
        dispose() {}
      });
      active = target;

      (commandHandlers.get("svn.blame.toggleFileBlameColumn") as () => void)();

      assert.equal(toggled, 0);
    });

    test("does not blame files scheduled for addition", async () => {
      let blameCalls = 0;
      const repository = {
        getResourceFromFile: () => undefined,
        blame: async () => {
          blameCalls++;
          return [];
        }
      } as unknown as Repository;
      lookup = async () => ({
        repository,
        resource: { type: Status.ADDED } as any
      });
      const target = fullEditor("/blame/added.txt");
      active = target;

      await (
        commandHandlers.get("svn.blame.toggleFile") as () => Promise<void>
      )();

      assert.equal(blameCalls, 0);
      assert.equal(
        (controller as any).sessions.has(target.document.uri.fsPath),
        false
      );
      assert.equal(informationMessages.length, 1);
      assert.match(informationMessages[0], /Commit the file first/);
    });

    test("still blames modified files with a known resource", async () => {
      let blameCalls = 0;
      const repository = {
        getResourceFromFile: () => undefined,
        blame: async () => {
          blameCalls++;
          return [];
        }
      } as unknown as Repository;
      lookup = async () => ({
        repository,
        resource: { type: Status.MODIFIED } as any
      });
      active = fullEditor("/blame/modified.txt");

      await (commandHandlers.get("svn.blame.show") as () => Promise<void>)();

      assert.equal(blameCalls, 1);
      assert.equal(
        (controller as any).sessions.has(active.document.uri.fsPath),
        true
      );
    });

    test("waits for initial status before checking an added file", async () => {
      const status = deferred<void>();
      let pending = true;
      let settled = false;
      let blameCalls = 0;
      const repository = {
        get isInitialStatusPending() {
          return pending;
        },
        initialStatusSettled: status.promise,
        getResourceFromFile: () => undefined,
        blame: async () => {
          blameCalls++;
          return [];
        }
      } as unknown as Repository;
      lookup = async () =>
        pending || !settled
          ? { repository }
          : { repository, resource: { type: Status.ADDED } as any };
      const target = fullEditor("/blame/added-pending.txt");
      active = target;

      const command = (
        commandHandlers.get("svn.blame.toggleFile") as () => Promise<void>
      )();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(blameCalls, 0);
      assert.equal(
        (controller as any).pendingBlame.has(target.document.uri.fsPath),
        true
      );

      pending = false;
      settled = true;
      status.resolve();
      await command;

      assert.equal(blameCalls, 0);
      assert.equal(
        (controller as any).sessions.has(target.document.uri.fsPath),
        false
      );
      assert.equal(informationMessages.length, 1);
      assert.match(informationMessages[0], /Commit the file first/);
    });

    test("applies a file blame toggle requested while blame is pending", async () => {
      const blame = deferred<SvnBlameLine[]>();
      let calls = 0;
      const repository = {
        getResourceFromFile: () => undefined,
        blame: async () => {
          calls++;
          return blame.promise;
        }
      } as unknown as Repository;
      lookup = async () => ({ repository });
      const target = fullEditor("/blame/pending-file.txt");
      const file = target.document.uri.fsPath;
      active = target;

      const show = (
        commandHandlers.get("svn.blame.show") as () => Promise<void>
      )();
      const toggle = (
        commandHandlers.get("svn.blame.toggleFile") as () => Promise<void>
      )();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal((controller as any).pendingBlame.has(file), true);

      blame.resolve([{ line: 1, revision: "-" }]);
      await Promise.all([show, toggle]);

      const session = (controller as any).sessions.get(file) as BlameSession;
      assert.ok(session);
      assert.equal(calls, 1);
      assert.equal(session.isFileBlameEnabled(), true);
    });

    test("closes a file blame only session without leaving ordinary blame enabled", async () => {
      const target = fullEditor("/blame/file-only.txt");
      const file = target.document.uri.fsPath;
      let blameCalls = 0;
      const repository = {
        getResourceFromFile: () => undefined,
        blame: async () => {
          blameCalls++;
          return [{ line: 1, revision: "-" }];
        }
      } as unknown as Repository;
      lookup = async () => ({ repository });
      active = target;

      await (
        commandHandlers.get("svn.blame.toggleFile") as () => Promise<void>
      )();
      const session = (controller as any).sessions.get(file) as BlameSession;
      assert.ok(session);
      assert.equal(session.isFileBlameEnabled(), true);
      assert.equal(session.isBlameEnabled(), false);

      await (
        commandHandlers.get("svn.blame.toggleFile") as () => Promise<void>
      )();
      assert.equal((controller as any).sessions.has(file), false);
      assert.equal(blameCalls, 1);
    });

    test("preserves ordinary blame across file blame toggles", async () => {
      const target = fullEditor("/blame/both.txt");
      const file = target.document.uri.fsPath;
      const repository = {
        getResourceFromFile: () => undefined,
        blame: async () => [{ line: 1, revision: "-" }]
      } as unknown as Repository;
      lookup = async () => ({ repository });
      active = target;

      await toggleBlame();
      const session = (controller as any).sessions.get(file) as BlameSession;
      assert.ok(session);
      assert.equal(session.isBlameEnabled(), true);
      assert.equal(session.isFileBlameEnabled(), false);

      await (
        commandHandlers.get("svn.blame.toggleFile") as () => Promise<void>
      )();
      assert.equal((controller as any).sessions.get(file), session);
      assert.equal(session.isFileBlameEnabled(), true);
      assert.equal(session.isBlameEnabled(), true);

      await (
        commandHandlers.get("svn.blame.toggleFile") as () => Promise<void>
      )();
      assert.equal((controller as any).sessions.get(file), session);
      assert.equal(session.isFileBlameEnabled(), false);
      assert.equal(session.isBlameEnabled(), true);
    });

    test("preserves file blame when ordinary blame is turned off", async () => {
      const target = fullEditor("/blame/ordinary-off.txt");
      const file = target.document.uri.fsPath;
      const repository = {
        getResourceFromFile: () => undefined,
        blame: async () => [{ line: 1, revision: "-" }]
      } as unknown as Repository;
      lookup = async () => ({ repository });
      active = target;

      await toggleBlame();
      await (
        commandHandlers.get("svn.blame.toggleFile") as () => Promise<void>
      )();
      const session = (controller as any).sessions.get(file) as BlameSession;
      assert.ok(session);
      assert.equal(session.isBlameEnabled(), true);
      assert.equal(session.isFileBlameEnabled(), true);

      await toggleBlame();
      assert.equal((controller as any).sessions.get(file), session);
      assert.equal(session.isBlameEnabled(), false);
      assert.equal(session.isFileBlameEnabled(), true);
    });

    test("ignores a repeated file blame toggle while file blame is still pending", async () => {
      const blame = deferred<SvnBlameLine[]>();
      const target = fullEditor("/blame/cancel-file.txt");
      const file = target.document.uri.fsPath;
      const repository = {
        getResourceFromFile: () => undefined,
        blame: async () => blame.promise
      } as unknown as Repository;
      lookup = async () => ({ repository });
      active = target;

      const open = (
        commandHandlers.get("svn.blame.toggleFile") as () => Promise<void>
      )();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal((controller as any).pendingBlame.has(file), true);

      await (
        commandHandlers.get("svn.blame.toggleFile") as () => Promise<void>
      )();
      assert.equal((controller as any).pendingBlame.has(file), true);

      blame.resolve([{ line: 1, revision: "-" }]);
      await open;
      const session = (controller as any).sessions.get(file) as BlameSession;
      assert.ok(session);
      assert.equal(session.isFileBlameEnabled(), true);
    });

    test("cancels a pending ordinary blame request when blame is toggled off", async () => {
      const blame = deferred<SvnBlameLine[]>();
      const target = fullEditor("/blame/cancel-ordinary.txt");
      const file = target.document.uri.fsPath;
      const repository = {
        getResourceFromFile: () => undefined,
        blame: async () => blame.promise
      } as unknown as Repository;
      lookup = async () => ({ repository });
      active = target;

      const open = toggleBlame();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal((controller as any).pendingBlame.has(file), true);

      await toggleBlame();
      assert.equal((controller as any).pendingBlame.has(file), false);

      blame.resolve([{ line: 1, revision: "-" }]);
      await open;
      assert.equal((controller as any).sessions.has(file), false);
    });

    test("preserves the file blame column when auto blame restarts on save", async () => {
      const target = fullEditor("/blame/save.txt");
      const file = target.document.uri.fsPath;
      let blameCalls = 0;
      const repository = {
        getResourceFromFile: () => undefined,
        blame: async () => {
          blameCalls++;
          return [{ line: 1, revision: "-" }];
        }
      } as unknown as Repository;
      lookup = async () => ({ repository });
      active = target;

      await (
        commandHandlers.get("svn.blame.toggleFile") as () => Promise<void>
      )();
      const first = (controller as any).sessions.get(file) as BlameSession;
      assert.ok(first);
      assert.equal(first.isFileBlameEnabled(), true);

      listeners.get("onDidSaveTextDocument")!(target.document);
      const second = await waitForReplacementSession(file, first);
      assert.equal(blameCalls, 2);
      assert.equal(second.isFileBlameEnabled(), true);
    });

    test("preserves a hidden file blame column when auto blame restarts on save", async () => {
      const target = fullEditor("/blame/save-hidden-column.txt");
      const file = target.document.uri.fsPath;
      let blameCalls = 0;
      const repository = {
        getResourceFromFile: () => undefined,
        blame: async () => {
          blameCalls++;
          return [{ line: 1, revision: "-" }];
        }
      } as unknown as Repository;
      lookup = async () => ({ repository });
      active = target;

      await (
        commandHandlers.get("svn.blame.toggleFile") as () => Promise<void>
      )();
      const first = (controller as any).sessions.get(file) as BlameSession;
      assert.ok(first);
      (commandHandlers.get("svn.blame.toggleFileBlameColumn") as () => void)();
      assert.equal(first.isFileBlameColumnVisible(), false);

      listeners.get("onDidSaveTextDocument")!(target.document);
      const second = await waitForReplacementSession(file, first);

      assert.equal(blameCalls, 2);
      assert.equal(second.isFileBlameEnabled(), true);
      assert.equal(second.isFileBlameColumnVisible(), false);
    });

    test("preserves both blame modes when auto blame restarts on save", async () => {
      const target = fullEditor("/blame/save-both.txt");
      const file = target.document.uri.fsPath;
      let blameCalls = 0;
      const repository = {
        getResourceFromFile: () => undefined,
        blame: async () => {
          blameCalls++;
          return [{ line: 1, revision: "-" }];
        }
      } as unknown as Repository;
      lookup = async () => ({ repository });
      active = target;

      await toggleBlame();
      await (
        commandHandlers.get("svn.blame.toggleFile") as () => Promise<void>
      )();
      const first = (controller as any).sessions.get(file) as BlameSession;
      assert.ok(first);

      listeners.get("onDidSaveTextDocument")!(target.document);
      const second = await waitForReplacementSession(file, first);
      assert.equal(blameCalls, 2);
      assert.equal(second.isBlameEnabled(), true);
      assert.equal(second.isFileBlameEnabled(), true);
    });

    test("re-renders an existing session when returning to a tab with auto-blame disabled", async () => {
      stub(workspace, "getConfiguration", () => ({
        get: () => false
      }));
      const first = fullEditor("/blame/tab-return-manual.txt");
      const second = fullEditor("/blame/tab-return-manual.txt");
      const rendered: TextEditor[] = [];
      const selected: TextEditor[] = [];
      (controller as any).sessions.set(first.document.uri.fsPath, {
        render(target: TextEditor) {
          rendered.push(target);
        },
        select: async (target: TextEditor) => {
          selected.push(target);
        },
        dispose() {}
      });

      active = second;
      visibleEditors = [second];
      listeners.get("onDidChangeActiveTextEditor")!(second);
      await new Promise(resolve => setImmediate(resolve));

      assert.deepStrictEqual(rendered, [second]);
      assert.deepStrictEqual(selected, [second]);
    });

    test("preserves file-blame-only mode and re-renders when returning to a tab with auto-blame enabled", async () => {
      const first = fullEditor("/blame/tab-return-auto.txt");
      const second = fullEditor("/blame/tab-return-auto.txt");
      const file = first.document.uri.fsPath;
      const repository = {
        getResourceFromFile: () => undefined,
        blame: async () => [{ line: 1, revision: "-" }]
      } as unknown as Repository;
      lookup = async () => ({ repository });
      active = first;
      visibleEditors = [first];

      await (
        commandHandlers.get("svn.blame.toggleFile") as () => Promise<void>
      )();
      const session = (controller as any).sessions.get(file) as BlameSession;
      assert.ok(session);
      assert.equal(session.isFileBlameEnabled(), true);
      assert.equal(session.isBlameEnabled(), false);

      const rendered: TextEditor[] = [];
      const selected: TextEditor[] = [];
      const origRender = session.render.bind(session);
      const origSelect = session.select.bind(session);
      session.render = target => {
        rendered.push(target);
        origRender(target);
      };
      session.select = async target => {
        selected.push(target);
        await origSelect(target);
      };

      active = second;
      visibleEditors = [second];
      listeners.get("onDidChangeActiveTextEditor")!(second);
      await new Promise(resolve => setImmediate(resolve));

      assert.equal(session.isFileBlameEnabled(), true);
      assert.equal(session.isBlameEnabled(), false);
      assert.deepStrictEqual(rendered, [second]);
      assert.deepStrictEqual(selected, [second]);
    });

    test("renders an existing session into newly visible split editors", () => {
      const first = fullEditor("/blame/split-visible.txt");
      const second = fullEditor("/blame/split-visible.txt");
      const rendered: TextEditor[] = [];
      const selected: TextEditor[] = [];
      (controller as any).sessions.set(first.document.uri.fsPath, {
        render(target: TextEditor) {
          rendered.push(target);
        },
        select: async (target: TextEditor) => {
          selected.push(target);
        },
        dispose() {}
      });
      active = first;
      visibleEditors = [first, second];

      listeners.get("onDidChangeVisibleTextEditors")!([first, second]);

      assert.deepStrictEqual(rendered, [first, second]);
      assert.deepStrictEqual(selected, [first]);
    });

    test("synchronizes sibling split editors when toggling file blame or ordinary blame", async () => {
      const first = fullEditor("/blame/split-toggle.txt");
      const second = fullEditor("/blame/split-toggle.txt");
      const file = first.document.uri.fsPath;
      const repository = {
        getResourceFromFile: () => undefined,
        blame: async () => [{ line: 1, revision: "-" }]
      } as unknown as Repository;
      lookup = async () => ({ repository });
      active = first;
      visibleEditors = [first, second];

      await toggleBlame();
      const session = (controller as any).sessions.get(file) as BlameSession;
      assert.ok(session);

      const rendered: TextEditor[] = [];
      const origRender = session.render.bind(session);
      session.render = target => {
        rendered.push(target);
        origRender(target);
      };

      await (
        commandHandlers.get("svn.blame.toggleFile") as () => Promise<void>
      )();
      assert.ok(rendered.includes(second));

      rendered.length = 0;
      await toggleBlame();
      assert.ok(rendered.includes(second));
    });

    test("renders into live visible editors instead of a stale editor when async blame completes", async () => {
      const blame = deferred<SvnBlameLine[]>();
      const stale = fullEditor("/blame/stale-async.txt");
      const replacement = fullEditor("/blame/stale-async.txt");
      const other = fullEditor("/blame/other-async.txt");
      const file = stale.document.uri.fsPath;
      let staleDecorations = 0;
      let replacementDecorations = 0;
      (stale as any).setDecorations = () => {
        staleDecorations++;
      };
      (replacement as any).setDecorations = () => {
        replacementDecorations++;
      };
      const repository = {
        getResourceFromFile: () => undefined,
        blame: async () => blame.promise
      } as unknown as Repository;
      lookup = async () => ({ repository });
      active = stale;
      visibleEditors = [stale];

      const pendingCmd = (
        commandHandlers.get("svn.blame.toggleFile") as () => Promise<void>
      )();
      await new Promise(resolve => setImmediate(resolve));

      // Switch away to another tab and return to a newly created TextEditor
      active = other;
      visibleEditors = [other];
      active = replacement;
      visibleEditors = [replacement];

      blame.resolve([{ line: 1, revision: "-", author: "alice" }]);
      await pendingCmd;

      assert.equal((controller as any).sessions.has(file), true);
      assert.equal(staleDecorations, 0);
      assert.ok(replacementDecorations > 0);
    });

    test("skips rendering a stale editor when user stays on another tab as async blame completes", async () => {
      const blame = deferred<SvnBlameLine[]>();
      const stale = fullEditor("/blame/stale-background.txt");
      const other = fullEditor("/blame/other-background.txt");
      const file = stale.document.uri.fsPath;
      let staleDecorations = 0;
      (stale as any).setDecorations = () => {
        staleDecorations++;
      };
      const repository = {
        getResourceFromFile: () => undefined,
        blame: async () => blame.promise
      } as unknown as Repository;
      lookup = async () => ({ repository });
      active = stale;
      visibleEditors = [stale];

      const pendingCmd = (
        commandHandlers.get("svn.blame.toggleFile") as () => Promise<void>
      )();
      await new Promise(resolve => setImmediate(resolve));

      active = other;
      visibleEditors = [other];

      blame.resolve([{ line: 1, revision: "-", author: "alice" }]);
      await pendingCmd;

      assert.equal((controller as any).sessions.has(file), true);
      assert.equal(staleDecorations, 0);
    });

    test("restores ordinary auto-blame instead of creating a hidden session when undo or save follows an aborted pending blame", async () => {
      const pendingBlame = deferred<SvnBlameLine[]>();
      const target = fullEditor("/blame/aborted-auto.txt");
      const file = target.document.uri.fsPath;
      let blameCalls = 0;
      const repository = {
        getResourceFromFile: () => undefined,
        blame: async () => {
          blameCalls++;
          return blameCalls === 1
            ? pendingBlame.promise
            : [{ line: 1, revision: "-" }];
        }
      } as unknown as Repository;
      lookup = async () => ({ repository });
      active = target;
      visibleEditors = [target];

      // Start auto-blame (pending)
      listeners.get("onDidChangeActiveTextEditor")!(target);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal((controller as any).pendingBlame.has(file), true);

      // Typing dirties the document and aborts the pending blame
      (target.document as any).isDirty = true;
      listeners.get("onDidChangeTextDocument")!({
        document: target.document,
        contentChanges: []
      });
      assert.equal((controller as any).pendingBlame.has(file), false);
      assert.equal((controller as any).sessions.has(file), false);

      // Undoing makes the document clean again and triggers restartAutoBlame
      (target.document as any).isDirty = false;
      listeners.get("onDidChangeTextDocument")!({
        document: target.document,
        contentChanges: []
      });
      pendingBlame.resolve([{ line: 1, revision: "-" }]);

      let session = (controller as any).sessions.get(file) as
        BlameSession | undefined;
      for (let i = 0; i < 20 && !session; i++) {
        await new Promise(resolve => setImmediate(resolve));
        session = (controller as any).sessions.get(file) as
          BlameSession | undefined;
      }
      assert.ok(session);
      assert.equal(session.isBlameEnabled(), true);
      assert.equal(session.isFileBlameEnabled(), false);
    });

    test("does not query blameLog in select when both blame modes are disabled", async () => {
      let logCalls = 0;
      const session = new BlameSession(
        {
          blameLog: async () => {
            logCalls++;
            return { msg: "unused" } as ISvnLogEntry;
          }
        } as unknown as Repository,
        [{ line: 1, revision: "42" }],
        false,
        false
      );
      try {
        await session.select(fullEditor("/blame/disabled-select.txt"));
        assert.equal(logCalls, 0);
      } finally {
        session.dispose();
      }
    });

    test("updates file blame immediately and debounces gutter and selection", async () => {
      const targets = [editor("/blame/one.txt"), editor("/blame/two.txt")];
      const counts = targets.map(() => ({
        fileBlame: 0,
        gutter: 0,
        select: 0
      }));
      targets.forEach((target, i) =>
        (controller as any).sessions.set(target.document.uri.fsPath, {
          renderFileBlame: () => counts[i].fileBlame++,
          renderGutter: () => counts[i].gutter++,
          select: () => counts[i].select++,
          dispose() {}
        })
      );
      const fire = () => {
        for (let i = 0; i < 3; i++)
          for (const target of targets) {
            listeners.get("onDidChangeTextEditorVisibleRanges")!({
              textEditor: target
            });
            listeners.get("onDidChangeTextEditorSelection")!({
              textEditor: target
            });
          }
      };
      fire();
      assert.deepStrictEqual(counts, [
        { fileBlame: 3, gutter: 0, select: 0 },
        { fileBlame: 3, gutter: 0, select: 0 }
      ]);
      await new Promise(resolve => setTimeout(resolve, 110));
      assert.deepStrictEqual(counts, [
        { fileBlame: 3, gutter: 1, select: 1 },
        { fileBlame: 3, gutter: 1, select: 1 }
      ]);
      fire();
      assert.deepStrictEqual(counts, [
        { fileBlame: 6, gutter: 1, select: 1 },
        { fileBlame: 6, gutter: 1, select: 1 }
      ]);
      listeners.get("onDidCloseTextDocument")!(targets[0].document);
      controller.dispose();
      await new Promise(resolve => setTimeout(resolve, 110));
      assert.deepStrictEqual(counts, [
        { fileBlame: 6, gutter: 1, select: 1 },
        { fileBlame: 6, gutter: 1, select: 1 }
      ]);
    });

    test("refreshes visible blame sessions when svn.blame.authorSeparator changes", () => {
      const target = fullEditor("/blame/config-sep.txt");
      let refreshed = 0;
      visibleEditors.push(target);
      (controller as any).sessions.set(target.document.uri.fsPath, {
        refreshDecorations(editorArg: TextEditor) {
          if (editorArg === target) refreshed++;
        },
        dispose() {}
      });

      listeners.get("onDidChangeConfiguration")!({
        affectsConfiguration: (section: string) =>
          section === "svn.blame.authorSeparator"
      });

      assert.strictEqual(refreshed, 1);
    });

    test("updates author palette and reloads clean sessions on ignoreWhitespace change", async () => {
      const target = fullEditor("/blame/config-palette-ws.txt");
      const file = target.document.uri.fsPath;
      const whitespaceArgsSeen: Array<string | undefined> = [];
      const repository = {
        getResourceFromFile: () => undefined,
        blame: async (
          _file: string,
          _signal?: AbortSignal,
          ignoreWhitespace?: string
        ) => {
          whitespaceArgsSeen.push(ignoreWhitespace);
          return [{ line: 1, revision: "1", author: "alice" }];
        }
      } as unknown as Repository;
      lookup = async () => ({ repository });
      active = target;
      visibleEditors.push(target);

      const settings: Record<string, unknown> = {
        "blame.auto": false,
        "blame.authorPalette": ["#112233", "#445566"],
        "blame.ignoreWhitespace": "eol"
      };
      stub(workspace, "getConfiguration", () => ({
        get: (key: string, defaultValue?: unknown) =>
          key in settings ? settings[key] : defaultValue
      }));

      await (
        commandHandlers.get("svn.blame.toggleFile") as () => Promise<void>
      )();
      const first = (controller as any).sessions.get(file) as BlameSession;
      assert.ok(first);
      assert.deepStrictEqual(whitespaceArgsSeen, ["eol"]);
      assert.strictEqual(first.getAuthorColors().get("alice"), "#112233");

      settings["blame.authorPalette"] = ["#AABBCC"];
      listeners.get("onDidChangeConfiguration")!({
        affectsConfiguration: (section: string) =>
          section === "svn.blame.authorPalette"
      });
      assert.strictEqual(first.getAuthorColors().get("alice"), "#AABBCC");

      settings["blame.ignoreWhitespace"] = "none";
      listeners.get("onDidChangeConfiguration")!({
        affectsConfiguration: (section: string) =>
          section === "svn.blame.ignoreWhitespace"
      });
      const second = await waitForReplacementSession(file, first);
      assert.ok(second);
      assert.deepStrictEqual(whitespaceArgsSeen, ["eol", "none"]);
      assert.strictEqual(second.isFileBlameEnabled(), true);
    });

    test("shows a cancellable notification progress bar and ignores duplicate Toggle File Blame clicks while loading", async () => {
      const blame = deferred<SvnBlameLine[]>();
      let blameCalls = 0;
      let aborted = false;
      const repository = {
        getResourceFromFile: () => undefined,
        blame: async (_file: string, signal?: AbortSignal) => {
          blameCalls++;
          signal?.addEventListener("abort", () => {
            aborted = true;
          });
          return blame.promise;
        }
      } as unknown as Repository;
      lookup = async () => ({ repository });
      const target = fullEditor("/blame/progress-dup.txt");
      const file = target.document.uri.fsPath;
      active = target;

      const progressStarts: Array<{
        location: ProgressLocation;
        title?: string;
        cancellable?: boolean;
      }> = [];
      let progressFinished = 0;
      stub(
        window,
        "withProgress",
        async (
          options: {
            location: ProgressLocation;
            title?: string;
            cancellable?: boolean;
          },
          task: (
            progress: { report: () => void },
            token: {
              isCancellationRequested: boolean;
              onCancellationRequested: (listener: () => void) => Disposable;
            }
          ) => Promise<unknown>
        ) => {
          progressStarts.push(options);
          try {
            return await task(
              { report() {} },
              {
                isCancellationRequested: false,
                onCancellationRequested: () => new Disposable(() => {})
              }
            );
          } finally {
            progressFinished++;
          }
        }
      );

      const first = (
        commandHandlers.get("svn.blame.toggleFile") as () => Promise<void>
      )();
      await new Promise(resolve => setImmediate(resolve));

      assert.equal(blameCalls, 1);
      assert.equal(progressStarts.length, 1);
      assert.strictEqual(
        progressStarts[0].location,
        ProgressLocation.Notification
      );
      assert.strictEqual(progressStarts[0].cancellable, true);
      assert.match(progressStarts[0].title ?? "", /progress-dup\.txt/);
      assert.equal(progressFinished, 0);

      // Repeated Toggle File Blame clicks during loading must be ignored.
      await (
        commandHandlers.get("svn.blame.toggleFile") as () => Promise<void>
      )();
      await (
        commandHandlers.get("svn.blame.toggleFile") as () => Promise<void>
      )();
      assert.equal(blameCalls, 1);
      assert.equal(aborted, false);
      assert.equal((controller as any).pendingBlame.has(file), true);

      blame.resolve([{ line: 1, revision: "5", author: "alice" }]);
      await first;

      assert.equal(progressFinished, 1);
      const session = (controller as any).sessions.get(file) as BlameSession;
      assert.ok(session);
      assert.equal(session.isFileBlameEnabled(), true);
      assert.equal(session.isBlameEnabled(), false);
    });

    test("cancels pending File Blame from the progress notification or Hide Blame", async () => {
      const errorMessages: string[] = [];
      stub(window, "showErrorMessage", (message: string) => {
        errorMessages.push(message);
        return Promise.resolve(undefined);
      });

      let abortCount = 0;
      const repository = {
        getResourceFromFile: () => undefined,
        blame: async (_file: string, signal?: AbortSignal) =>
          new Promise<SvnBlameLine[]>((_resolve, reject) => {
            signal?.addEventListener("abort", () => {
              abortCount++;
              reject(new SvnCancellationError());
            });
          })
      } as unknown as Repository;
      lookup = async () => ({ repository });

      let cancelProgress: (() => void) | undefined;
      let progressFinished = 0;
      stub(
        window,
        "withProgress",
        async (
          _options: unknown,
          task: (
            progress: { report: () => void },
            token: {
              isCancellationRequested: boolean;
              onCancellationRequested: (listener: () => void) => Disposable;
            }
          ) => Promise<unknown>
        ) => {
          const emitter = new EventEmitter<void>();
          cancelProgress = () => emitter.fire();
          try {
            return await task(
              { report() {} },
              {
                isCancellationRequested: false,
                onCancellationRequested: listener => emitter.event(listener)
              }
            );
          } finally {
            emitter.dispose();
            progressFinished++;
          }
        }
      );

      // 1. Cancel from progress notification button
      const firstTarget = fullEditor("/blame/progress-cancel.txt");
      active = firstTarget;
      const firstRun = (
        commandHandlers.get("svn.blame.toggleFile") as () => Promise<void>
      )();
      await new Promise(resolve => setImmediate(resolve));
      assert.ok(cancelProgress);
      cancelProgress!();
      await firstRun;

      assert.equal(abortCount, 1);
      assert.equal(progressFinished, 1);
      assert.equal(
        (controller as any).sessions.has(firstTarget.document.uri.fsPath),
        false
      );
      assert.equal(
        (controller as any).pendingBlame.has(firstTarget.document.uri.fsPath),
        false
      );

      // 2. Cancel via SVN: Hide Blame while loading
      const secondTarget = fullEditor("/blame/progress-hide.txt");
      active = secondTarget;
      const secondRun = (
        commandHandlers.get("svn.blame.toggleFile") as () => Promise<void>
      )();
      await new Promise(resolve => setImmediate(resolve));
      (commandHandlers.get("svn.blame.hide") as () => void)();
      await secondRun;

      assert.equal(abortCount, 2);
      assert.equal(progressFinished, 2);
      assert.equal(
        (controller as any).sessions.has(secondTarget.document.uri.fsPath),
        false
      );
      assert.equal(errorMessages.length, 0);
    });

    test("does not show notification progress for non-interactive auto-blame", async () => {
      let progressCalls = 0;
      stub(window, "withProgress", async () => {
        progressCalls++;
      });
      const repository = {
        getResourceFromFile: () => undefined,
        blame: async () => [{ line: 1, revision: "1", author: "alice" }]
      } as unknown as Repository;
      lookup = async () => ({ repository });
      active = fullEditor("/blame/auto-no-progress.txt");
      opened.fire(repository);
      await new Promise(resolve => setImmediate(resolve));

      assert.equal(progressCalls, 0);
      assert.equal(
        (controller as any).sessions.has(active.document.uri.fsPath),
        true
      );
    });

    test("opens the revision log document via svn.blame.openRevisionLog", async () => {
      const openedUris: Uri[] = [];
      stub(commands, "executeCommand", async (command: string, uri?: Uri) => {
        if (command === "vscode.open" && uri) {
          openedUris.push(uri);
        }
      });

      const handler = commandHandlers.get("svn.blame.openRevisionLog") as (
        root?: string,
        rev?: string
      ) => Promise<void>;
      assert.ok(handler);

      await handler("/tmp/wc", "-");
      assert.strictEqual(openedUris.length, 0);

      await handler("/tmp/wc", "2755");
      assert.strictEqual(openedUris.length, 1);
      assert.strictEqual(openedUris[0].scheme, "svn");
      assert.match(openedUris[0].path, /svn\.log$/);
    });

    test("forwards cancellation token from hover provider to blame session", async () => {
      const target = fullEditor("/blame/hover-token.txt");
      const tokenSource = new CancellationTokenSource();
      let receivedToken: CancellationToken | undefined;
      const expected = new Hover(new MarkdownString("test"));
      (controller as any).sessions.set(target.document.uri.fsPath, {
        getFileBlameHover: (
          _document: unknown,
          _position: unknown,
          token?: CancellationToken
        ) => {
          receivedToken = token;
          return expected;
        },
        dispose() {}
      });

      try {
        assert.ok(hoverProvider);
        const result = await hoverProvider.provideHover(
          target.document,
          new Position(0, 0),
          tokenSource.token
        );
        assert.strictEqual(result, expected);
        assert.strictEqual(receivedToken, tokenSource.token);
      } finally {
        tokenSource.dispose();
      }
    });
  });
});
