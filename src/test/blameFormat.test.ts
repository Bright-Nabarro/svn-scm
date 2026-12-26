import * as assert from "assert";
import {
  activeBlameText,
  buildFileBlameRangeEntries,
  fileBlameAuthorMax,
  fileBlameVisibleRange,
  fileBlameText,
  fileBlameViewportRange,
  FILE_BLAME_AUTHOR_MAX,
  formatBlameAuthor,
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

  test("formats valid blame dates as UTC YYYY/MM/DD and skips invalid values", () => {
    assert.strictEqual(
      formatBlameDate("2025-01-02T03:04:05.000000Z"),
      "2025/01/02"
    );
    assert.strictEqual(formatBlameDate(undefined), "");
    assert.strictEqual(formatBlameDate(""), "");
    assert.strictEqual(formatBlameDate("not-a-date"), "");
  });

  test("formats active-line blame text with author, date, and revision", () => {
    assert.strictEqual(
      activeBlameText({
        line: 1,
        revision: "42",
        author: "alice",
        date: "2025-01-02T03:04:05Z"
      }),
      "alice · 2025/01/02 · r42"
    );
    assert.strictEqual(
      activeBlameText({
        line: 1,
        revision: "42",
        author: "alice"
      }),
      "alice · r42"
    );
    assert.strictEqual(
      activeBlameText({
        line: 1,
        revision: "42",
        date: "2025-01-02T03:04:05Z"
      }),
      "2025/01/02 · r42"
    );
    assert.strictEqual(
      activeBlameText({
        line: 1,
        revision: "-"
      }),
      "local"
    );
  });

  test("extracts the local part for email-style authors and preserves other names", () => {
    assert.strictEqual(
      formatBlameAuthor("zhang.wei@acme-corp.com"),
      "zhang.wei"
    );
    assert.strictEqual(formatBlameAuthor("  lin17@qq.com  "), "lin17");
    assert.strictEqual(formatBlameAuthor("chen_hao"), "chen_hao");
    assert.strictEqual(formatBlameAuthor("@bot"), "@bot");
    assert.strictEqual(formatBlameAuthor("alice@"), "alice@");
    assert.strictEqual(formatBlameAuthor("a@b@c.com"), "a@b@c.com");
    assert.strictEqual(formatBlameAuthor("alice @ corp"), "alice @ corp");
    assert.strictEqual(formatBlameAuthor(undefined), "");
    assert.strictEqual(formatBlameAuthor("   "), "");
  });

  test("supports disabling or customizing the author separator", () => {
    assert.strictEqual(
      formatBlameAuthor("zhang.wei@acme-corp.com", ""),
      "zhang.wei@acme-corp.com"
    );
    assert.strictEqual(
      formatBlameAuthor("zhang.wei@acme-corp.com", "."),
      "zhang"
    );
    assert.strictEqual(formatBlameAuthor("alice-ext", "-"), "alice");
    assert.strictEqual(formatBlameAuthor("Alice Chen", " "), "Alice");
    assert.strictEqual(formatBlameAuthor(".hidden", "."), ".hidden");

    assert.strictEqual(
      activeBlameText(
        {
          line: 1,
          revision: "42",
          author: "zhang.wei@acme-corp.com",
          date: "2025-01-02T03:04:05Z"
        },
        ""
      ),
      "zhang.wei@acme-corp.com · 2025/01/02 · r42"
    );

    const fullColumn = fileBlameText(
      {
        line: 1,
        revision: "42",
        author: "zhang.wei@acme-corp.com"
      },
      ""
    );
    assert.strictEqual(
      fullColumn.slice(0, FILE_BLAME_AUTHOR_MAX),
      "zhang.wei@acme…"
    );

    const customEntries = buildFileBlameRangeEntries(
      [{ line: 1, revision: "42", author: "zhang.wei@acme-corp.com" }],
      0,
      0,
      undefined,
      "."
    );
    assert.strictEqual(
      customEntries[0].text,
      `${"zhang".padEnd(FILE_BLAME_AUTHOR_MAX, "\u00a0")} r42`
    );
  });

  test("scales author truncation width from file blame column width", () => {
    assert.strictEqual(fileBlameAuthorMax(26), FILE_BLAME_AUTHOR_MAX);
    assert.strictEqual(fileBlameAuthorMax(40), 29);
    assert.strictEqual(fileBlameAuthorMax(12), 4);

    const wide = fileBlameText(
      {
        line: 1,
        revision: "9",
        author: "alexander.maximilian@core-systems.org"
      },
      { authorMax: fileBlameAuthorMax(40) }
    );
    assert.strictEqual(
      wide,
      `${"alexander.maximilian".padEnd(29, "\u00a0")} r9`
    );
  });

  test("compacts consecutive same-revision lines when compactConsecutiveLines is enabled", () => {
    const authorColors = new Map([["alice", "#alice"]]);
    const entries = buildFileBlameRangeEntries(
      [
        { line: 1, revision: "1", author: "alice" },
        { line: 2, revision: "1", author: "alice" },
        { line: 4, revision: "1", author: "alice" }
      ],
      0,
      3,
      authorColors,
      { compactConsecutiveLines: true }
    );

    const expectedLabel = fileBlameText({
      line: 1,
      revision: "1",
      author: "alice"
    });
    assert.deepStrictEqual(
      entries.map(entry => [
        entry.line,
        entry.leader,
        entry.text,
        entry.authorColor
      ]),
      [
        [1, true, expectedLabel, "#alice"],
        [2, false, "\u00a0", "#alice"],
        [3, false, "\u00a0", undefined],
        [4, true, expectedLabel, "#alice"]
      ]
    );
  });

  test("formats email-style authors without the domain in active and file blame labels", () => {
    assert.strictEqual(
      activeBlameText({
        line: 1,
        revision: "42",
        author: "zhang.wei@acme-corp.com",
        date: "2025-01-02T03:04:05Z"
      }),
      "zhang.wei · 2025/01/02 · r42"
    );

    const compact = fileBlameText({
      line: 1,
      revision: "42",
      author: "zhang.wei@acme-corp.com"
    });
    assert.strictEqual(
      compact,
      `${"zhang.wei".padEnd(FILE_BLAME_AUTHOR_MAX, "\u00a0")} r42`
    );

    const longLocalPart = fileBlameText({
      line: 1,
      revision: "7",
      author: "alexander.maximilian@core-systems.org"
    });
    assert.strictEqual(
      longLocalPart.slice(0, FILE_BLAME_AUTHOR_MAX),
      "alexander.maxi…"
    );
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

  test("shows labels on every attributed line and keeps placeholders for edited lines", () => {
    const entries = buildFileBlameRangeEntries(
      [
        { line: 1, revision: "1", author: "alice" },
        { line: 3, revision: "1", author: "alice" },
        { line: 4, revision: "1", author: "alice" }
      ],
      0,
      4
    );

    const expectedLabel = fileBlameText({
      line: 1,
      revision: "1",
      author: "alice"
    });
    assert.deepStrictEqual(
      entries.map(entry => [entry.line, entry.leader, entry.text]),
      [
        [1, true, expectedLabel],
        [2, false, "\u00a0"],
        [3, true, expectedLabel],
        [4, true, expectedLabel],
        [5, false, "\u00a0"]
      ]
    );
  });

  test("carries author colors for every attributed line and skips placeholders", () => {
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
        [4, true, "#bob"],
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
