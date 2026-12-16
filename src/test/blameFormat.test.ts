import * as assert from "assert";
import {
  buildFileBlameEntries,
  buildFileBlameRangeEntries,
  fileBlameVisibleRange,
  fileBlameText,
  fileBlameViewportRange,
  FILE_BLAME_AUTHOR_MAX,
  formatBlameDate,
  revisionLabel,
  shouldRefreshFileBlameViewport,
  shouldUseFileBlameViewport,
  sliceFileBlameLines
} from "../blameFormat";

suite("file blame formatting", () => {
  test("labels committed and local revisions", () => {
    assert.strictEqual(revisionLabel("123"), "r123");
    assert.strictEqual(revisionLabel("-"), "local");
  });

  test("formats dates as yyyy/mm/dd", () => {
    assert.strictEqual(formatBlameDate("2025-01-01T00:00:00Z"), "2025/01/01");
    assert.strictEqual(formatBlameDate(undefined), "");
    assert.strictEqual(formatBlameDate("not-a-date"), "");
  });

  test("aligns author and revision", () => {
    const text = fileBlameText({
      line: 1,
      revision: "42",
      author: "alice",
      date: "2025-01-01T00:00:00Z"
    });
    const author = text.slice(0, FILE_BLAME_AUTHOR_MAX);
    const revision = text.slice(FILE_BLAME_AUTHOR_MAX).trimStart();

    assert.strictEqual(author.length, FILE_BLAME_AUTHOR_MAX);
    assert.strictEqual(author.trimEnd(), "alice");
    assert.strictEqual(revision, "r42");
  });

  test("omits dates from file blame text", () => {
    const withDate = fileBlameText({
      line: 1,
      revision: "1",
      author: "alice",
      date: "2025-01-01T00:00:00Z"
    });
    const withoutDate = fileBlameText({
      line: 1,
      revision: "1",
      author: "alice"
    });

    assert.strictEqual(withDate, withoutDate);
    assert.strictEqual(
      withDate,
      `${"alice".padEnd(FILE_BLAME_AUTHOR_MAX, "\u00a0")} r1`
    );
  });

  test("truncates long author names", () => {
    const text = fileBlameText({
      line: 1,
      revision: "1",
      author: "abcdefghijklmnopqrstuvwxyz"
    });
    const author = text.slice(0, FILE_BLAME_AUTHOR_MAX);

    assert.strictEqual(author.length, FILE_BLAME_AUTHOR_MAX);
    assert.strictEqual(author, "abcdefghijklmn…");
  });

  test("compacts consecutive lines from the same revision", () => {
    const entries = buildFileBlameEntries(
      [
        { line: 1, revision: "1", author: "alice" },
        { line: 2, revision: "1", author: "alice" },
        { line: 3, revision: "2", author: "bob" }
      ],
      true
    );

    assert.strictEqual(
      entries[0].text,
      fileBlameText({ line: 1, revision: "1", author: "alice" })
    );
    assert.strictEqual(entries[1].text, " ");
    assert.strictEqual(
      entries[2].text,
      fileBlameText({ line: 3, revision: "2", author: "bob" })
    );
    assert.deepStrictEqual(
      entries.map(entry => entry.leader),
      [true, false, true]
    );
  });

  test("can render every line without compaction", () => {
    const entries = buildFileBlameEntries(
      [
        { line: 1, revision: "1", author: "alice" },
        { line: 2, revision: "1", author: "alice" }
      ],
      false
    );

    assert.deepStrictEqual(
      entries.map(entry => entry.text),
      [
        fileBlameText({ line: 1, revision: "1", author: "alice" }),
        fileBlameText({ line: 2, revision: "1", author: "alice" })
      ]
    );
  });

  test("carries author colors on leader and compact entries", () => {
    const authorColors = new Map([
      ["alice", "#alice"],
      ["bob", "#bob"]
    ]);
    const entries = buildFileBlameEntries(
      [
        { line: 1, revision: "1", author: "alice" },
        { line: 2, revision: "1", author: "alice" },
        { line: 3, revision: "2", author: "bob" },
        { line: 4, revision: "3" }
      ],
      true,
      authorColors
    );

    assert.deepStrictEqual(
      entries.map(entry => [entry.line, entry.leader, entry.authorColor]),
      [
        [1, true, "#alice"],
        [2, false, "#alice"],
        [3, true, "#bob"],
        [4, true, undefined]
      ]
    );
  });

  test("keeps placeholders for edited and newly inserted lines", () => {
    const entries = buildFileBlameRangeEntries(
      [
        { line: 1, revision: "1", author: "alice" },
        { line: 3, revision: "1", author: "alice" },
        { line: 4, revision: "1", author: "alice" }
      ],
      0,
      4
    );

    assert.deepStrictEqual(
      entries.map(entry => [entry.line, entry.leader, entry.text]),
      [
        [1, true, fileBlameText({ line: 1, revision: "1", author: "alice" })],
        [2, false, "\u00a0"],
        [3, true, fileBlameText({ line: 3, revision: "1", author: "alice" })],
        [4, false, "\u00a0"],
        [5, false, "\u00a0"]
      ]
    );
  });

  test("carries author colors for range leaders, followers and placeholders", () => {
    const authorColors = new Map([
      ["alice", "#alice"],
      ["bob", "#bob"]
    ]);
    const entries = buildFileBlameRangeEntries(
      [
        { line: 1, revision: "1", author: "alice" },
        { line: 3, revision: "2", author: "bob" },
        { line: 4, revision: "2", author: "bob" }
      ],
      0,
      4,
      authorColors
    );

    assert.deepStrictEqual(
      entries.map(entry => [entry.line, entry.leader, entry.authorColor]),
      [
        [1, true, "#alice"],
        [2, false, undefined],
        [3, true, "#bob"],
        [4, false, "#bob"],
        [5, false, undefined]
      ]
    );
  });

  test("builds a placeholder-only range for unattributed lines", () => {
    assert.deepStrictEqual(buildFileBlameRangeEntries([], 2, 4), [
      { line: 3, text: "\u00a0", leader: false },
      { line: 4, text: "\u00a0", leader: false },
      { line: 5, text: "\u00a0", leader: false }
    ]);
    assert.deepStrictEqual(buildFileBlameRangeEntries([], 2, 1), []);
  });

  test("pads the viewport range around the visible span", () => {
    assert.deepStrictEqual(
      fileBlameViewportRange(
        [{ start: { line: 1000 }, end: { line: 1049 } }],
        5000
      ),
      { from: 500, to: 1549 }
    );
  });

  test("clamps the viewport range at document edges", () => {
    assert.deepStrictEqual(
      fileBlameViewportRange([{ start: { line: 0 }, end: { line: 10 } }], 100),
      { from: 0, to: 99 }
    );
    assert.deepStrictEqual(
      fileBlameViewportRange(
        [{ start: { line: 4900 }, end: { line: 4950 } }],
        5000
      ),
      { from: 4400, to: 4999 }
    );
  });

  test("returns no viewport range without visible ranges", () => {
    assert.strictEqual(fileBlameViewportRange([], 100), undefined);
    assert.strictEqual(
      fileBlameViewportRange([{ start: { line: 0 }, end: { line: 1 } }], 0),
      undefined
    );
  });

  test("slices blame lines by an inclusive zero-based range", () => {
    const lines = [
      { line: 1, revision: "1" },
      { line: 4, revision: "2" },
      { line: 7, revision: "3" },
      { line: 9, revision: "4" }
    ];

    assert.deepStrictEqual(
      sliceFileBlameLines(lines, 1, 6).map(line => line.line),
      [4, 7]
    );
    assert.deepStrictEqual(
      sliceFileBlameLines(lines, 0, 0).map(line => line.line),
      [1]
    );
    assert.deepStrictEqual(sliceFileBlameLines(lines, 10, 20), []);
    assert.deepStrictEqual(sliceFileBlameLines(lines, 5, 4), []);
  });

  test("sliced formatting matches filtering the full result", () => {
    const authorColors = new Map([
      ["a", "#a"],
      ["b", "#b"],
      ["c", "#c"],
      ["d", "#d"]
    ]);
    const lines = [
      { line: 1, revision: "1", author: "a" },
      { line: 4, revision: "2", author: "b" },
      { line: 7, revision: "3", author: "c" },
      { line: 9, revision: "4", author: "d" }
    ];
    const sliced = buildFileBlameEntries(
      sliceFileBlameLines(lines, 1, 6),
      false,
      authorColors
    );
    const filtered = buildFileBlameEntries(lines, false, authorColors).filter(
      entry => entry.line - 1 >= 1 && entry.line - 1 <= 6
    );

    assert.deepStrictEqual(sliced, filtered);
  });

  test("reports the visible span", () => {
    assert.deepStrictEqual(
      fileBlameVisibleRange([
        { start: { line: 3 }, end: { line: 9 } },
        { start: { line: 12 }, end: { line: 15 } }
      ]),
      { from: 3, to: 15 }
    );
    assert.strictEqual(fileBlameVisibleRange([]), undefined);
  });

  test("uses viewport rendering only when both limits are exceeded", () => {
    assert.strictEqual(shouldUseFileBlameViewport(10000, 2000), false);
    assert.strictEqual(shouldUseFileBlameViewport(10001, 2000), false);
    assert.strictEqual(shouldUseFileBlameViewport(10000, 2001), false);
    assert.strictEqual(shouldUseFileBlameViewport(10001, 2001), true);
  });

  test("refreshes the viewport only near its rendered edges", () => {
    assert.strictEqual(
      shouldRefreshFileBlameViewport(700, 900, 500, 1549),
      false
    );
    assert.strictEqual(
      shouldRefreshFileBlameViewport(500, 900, 500, 1549),
      true
    );
    assert.strictEqual(
      shouldRefreshFileBlameViewport(700, 1500, 500, 1549),
      true
    );
  });

  test("does not refresh a viewport clamped at a document edge", () => {
    assert.strictEqual(
      shouldRefreshFileBlameViewport(9990, 9999, 9490, 9999, 150, 10000),
      false
    );
    assert.strictEqual(
      shouldRefreshFileBlameViewport(0, 40, 0, 540, 150, 10000),
      false
    );
    assert.strictEqual(
      shouldRefreshFileBlameViewport(4400, 4450, 0, 4500, 150, 10000),
      true
    );
  });
});
