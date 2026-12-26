import * as assert from "assert";
import {
  buildFileBlameEntriesForRanges,
  buildFileBlameRangeEntries,
  fileBlameText,
  fileBlameViewportRanges,
  fileBlameVisibleRanges,
  FILE_BLAME_AUTHOR_MAX,
  isBlameLogRevision,
  mergeFileBlameRanges,
  normalizeBlameCommitMessage,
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

  test("validates numeric revisions for blame log lookups", () => {
    assert.strictEqual(isBlameLogRevision("0"), true);
    assert.strictEqual(isBlameLogRevision("42"), true);
    assert.strictEqual(isBlameLogRevision("123456"), true);
    assert.strictEqual(isBlameLogRevision("-"), false);
    assert.strictEqual(isBlameLogRevision(""), false);
    assert.strictEqual(isBlameLogRevision("HEAD"), false);
    assert.strictEqual(isBlameLogRevision("12a"), false);
    assert.strictEqual(isBlameLogRevision("\\d"), false);
  });

  test("normalizes empty, whitespace-only, and multiline commit messages", () => {
    assert.strictEqual(normalizeBlameCommitMessage(undefined), undefined);
    assert.strictEqual(normalizeBlameCommitMessage(""), undefined);
    assert.strictEqual(normalizeBlameCommitMessage("   \r\n\t  "), undefined);
    assert.strictEqual(
      normalizeBlameCommitMessage("  Single line message  \n"),
      "Single line message"
    );
    assert.strictEqual(
      normalizeBlameCommitMessage("Summary\r\n\r\n- item 1\r\n- item 2\r\n"),
      "Summary\n\n- item 1\n- item 2"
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

  test("builds entries across disjoint ranges while compacting within each range", () => {
    const entries = buildFileBlameEntriesForRanges(
      [
        { line: 1, revision: "1", author: "alice" },
        { line: 2, revision: "1", author: "alice" },
        { line: 3, revision: "1", author: "alice" },
        { line: 500, revision: "1", author: "alice" },
        { line: 501, revision: "1", author: "alice" }
      ],
      [
        { from: 499, to: 500 },
        { from: 0, to: 0 }
      ]
    );

    assert.deepStrictEqual(
      entries.map(entry => [entry.line, entry.leader, entry.text]),
      [
        [1, true, fileBlameText({ line: 1, revision: "1", author: "alice" })],
        [
          500,
          true,
          fileBlameText({ line: 500, revision: "1", author: "alice" })
        ],
        [501, false, "\u00a0"]
      ]
    );
  });

  test("merges overlapping and adjacent ranges without mutating input", () => {
    const input = [
      { from: 10, to: 15 },
      { from: 0, to: 4 },
      { from: 5, to: 7 },
      { from: 12, to: 20 },
      { from: 30, to: 25 }
    ];
    assert.deepStrictEqual(mergeFileBlameRanges(input), [
      { from: 0, to: 7 },
      { from: 10, to: 20 }
    ]);
    assert.deepStrictEqual(input[0], { from: 10, to: 15 });
  });

  test("pads the viewport range around a single visible span", () => {
    assert.deepStrictEqual(
      fileBlameViewportRanges(
        [{ start: { line: 1000 }, end: { line: 1049 } }],
        5000
      ),
      [{ from: 500, to: 1549 }]
    );
  });

  test("clamps the viewport range at document edges", () => {
    assert.deepStrictEqual(
      fileBlameViewportRanges([{ start: { line: 0 }, end: { line: 10 } }], 100),
      [{ from: 0, to: 99 }]
    );
    assert.deepStrictEqual(
      fileBlameViewportRanges(
        [{ start: { line: 4900 }, end: { line: 4950 } }],
        5000
      ),
      [{ from: 4400, to: 4999 }]
    );
  });

  test("returns no viewport ranges without visible ranges or lines", () => {
    assert.deepStrictEqual(fileBlameViewportRanges([], 100), []);
    assert.deepStrictEqual(
      fileBlameViewportRanges([{ start: { line: 0 }, end: { line: 1 } }], 0),
      []
    );
  });

  test("keeps disjoint folded visible ranges bounded instead of spanning the whole file", () => {
    const visibleRanges = [{ start: { line: 0 }, end: { line: 0 } }];
    for (let start = 499; start <= 9999; start += 500) {
      visibleRanges.push({ start: { line: start }, end: { line: start + 1 } });
    }
    assert.strictEqual(visibleRanges.length, 21);

    const viewport = fileBlameViewportRanges(visibleRanges, 10051);
    assert.strictEqual(viewport.length, 21);
    assert.deepStrictEqual(viewport[0], { from: 0, to: 0 });
    assert.deepStrictEqual(viewport[1], { from: 499, to: 500 });
    assert.deepStrictEqual(viewport[20], { from: 9999, to: 10050 });

    const totalRenderedLines = viewport.reduce(
      (sum, range) => sum + (range.to - range.from + 1),
      0
    );
    // 1 + 19 * 2 + 52 = 91 lines instead of 10,051
    assert.strictEqual(totalRenderedLines, 91);
  });

  test("pads only outer edges for mid-file folded visible ranges", () => {
    const visibleRanges = [{ start: { line: 1000 }, end: { line: 1000 } }];
    for (let start = 1499; start <= 10999; start += 500) {
      visibleRanges.push({ start: { line: start }, end: { line: start + 1 } });
    }

    const viewport = fileBlameViewportRanges(visibleRanges, 20000);
    assert.strictEqual(viewport.length, 21);
    assert.deepStrictEqual(viewport[0], { from: 500, to: 1000 });
    assert.deepStrictEqual(viewport[1], { from: 1499, to: 1500 });
    assert.deepStrictEqual(viewport[20], { from: 10999, to: 11500 });

    const totalRenderedLines = viewport.reduce(
      (sum, range) => sum + (range.to - range.from + 1),
      0
    );
    assert.strictEqual(totalRenderedLines, 1041);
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

  test("normalizes and merges visible ranges without collapsing folded gaps", () => {
    assert.deepStrictEqual(
      fileBlameVisibleRanges([
        { start: { line: 12 }, end: { line: 15 } },
        { start: { line: 3 }, end: { line: 6 } },
        { start: { line: 7 }, end: { line: 9 } }
      ]),
      [
        { from: 3, to: 9 },
        { from: 12, to: 15 }
      ]
    );
    assert.deepStrictEqual(
      fileBlameVisibleRanges([{ start: { line: -5 }, end: { line: 20 } }], 10),
      [{ from: 0, to: 9 }]
    );
    assert.deepStrictEqual(fileBlameVisibleRanges([]), []);
  });

  test("uses viewport rendering when either line or revision limit is exceeded", () => {
    assert.strictEqual(shouldUseFileBlameViewport(10000, 2000), false);
    assert.strictEqual(shouldUseFileBlameViewport(10001, 2000), true);
    assert.strictEqual(shouldUseFileBlameViewport(15001, 50), true);
    assert.strictEqual(shouldUseFileBlameViewport(10000, 2001), true);
    assert.strictEqual(shouldUseFileBlameViewport(5000, 2001), true);
    assert.strictEqual(shouldUseFileBlameViewport(10001, 2001), true);
  });

  test("refreshes the viewport only near its rendered edges", () => {
    assert.strictEqual(
      shouldRefreshFileBlameViewport(
        [{ from: 700, to: 900 }],
        [{ from: 500, to: 1549 }]
      ),
      false
    );
    assert.strictEqual(
      shouldRefreshFileBlameViewport(
        [{ from: 500, to: 900 }],
        [{ from: 500, to: 1549 }]
      ),
      true
    );
    assert.strictEqual(
      shouldRefreshFileBlameViewport(
        [{ from: 700, to: 1500 }],
        [{ from: 500, to: 1549 }]
      ),
      true
    );
    assert.strictEqual(
      shouldRefreshFileBlameViewport([{ from: 700, to: 900 }], []),
      true
    );
    assert.strictEqual(
      shouldRefreshFileBlameViewport([], [{ from: 500, to: 1549 }]),
      false
    );
  });

  test("does not refresh a viewport clamped at a document edge", () => {
    assert.strictEqual(
      shouldRefreshFileBlameViewport(
        [{ from: 9990, to: 9999 }],
        [{ from: 9490, to: 9999 }],
        150,
        10000
      ),
      false
    );
    assert.strictEqual(
      shouldRefreshFileBlameViewport(
        [{ from: 0, to: 40 }],
        [{ from: 0, to: 540 }],
        150,
        10000
      ),
      false
    );
    assert.strictEqual(
      shouldRefreshFileBlameViewport(
        [{ from: 4400, to: 4450 }],
        [{ from: 0, to: 4500 }],
        150,
        10000
      ),
      true
    );
  });

  test("evaluates viewport refresh accurately for disjoint folded ranges", () => {
    const edgeVisible = [
      { from: 0, to: 0 },
      { from: 499, to: 500 },
      { from: 9999, to: 10000 }
    ];
    const edgeRendered = [
      { from: 0, to: 0 },
      { from: 499, to: 500 },
      { from: 9999, to: 10050 }
    ];
    // Covered and clamped at both document edges.
    assert.strictEqual(
      shouldRefreshFileBlameViewport(edgeVisible, edgeRendered, 150, 10051),
      false
    );
    // Unfolding an interior gap exposes unrendered lines -> must refresh.
    assert.strictEqual(
      shouldRefreshFileBlameViewport(
        [
          { from: 0, to: 0 },
          { from: 499, to: 520 },
          { from: 9999, to: 10000 }
        ],
        edgeRendered,
        150,
        10051
      ),
      true
    );

    const midRendered = [
      { from: 1500, to: 2020 },
      { from: 5000, to: 5520 }
    ];
    // Scrolling slightly within outer buffers does not refresh.
    assert.strictEqual(
      shouldRefreshFileBlameViewport(
        [
          { from: 2005, to: 2020 },
          { from: 5000, to: 5025 }
        ],
        midRendered,
        150,
        20000
      ),
      false
    );
    // Scrolling near the outer top or bottom buffer triggers refresh.
    assert.strictEqual(
      shouldRefreshFileBlameViewport(
        [
          { from: 1600, to: 1640 },
          { from: 5000, to: 5025 }
        ],
        midRendered,
        150,
        20000
      ),
      true
    );
    assert.strictEqual(
      shouldRefreshFileBlameViewport(
        [
          { from: 2005, to: 2020 },
          { from: 5000, to: 5400 }
        ],
        midRendered,
        150,
        20000
      ),
      true
    );
  });
});
