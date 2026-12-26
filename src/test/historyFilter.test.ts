import * as assert from "assert";
import { ISvnLogEntry } from "../common/types";
import {
  createAllHistoryRange,
  createDefaultSearchRange,
  createPresetDateRange,
  formatHistoryFilterDescription,
  formatHistoryFilterMessage,
  isHistoryFilterActive,
  matchesHistoryFilter,
  parseDateRangeInput,
  parseRevisionRangeInput,
  tokenizeKeyword
} from "../historyView/historyFilter";

function makeEntry(overrides: Partial<ISvnLogEntry> = {}): ISvnLogEntry {
  return {
    revision: "18500",
    author: "alice.chen@cloud-eng.dev",
    date: "2024-05-15T10:30:00.000Z",
    msg: "feat(auth): refresh oauth token rotation",
    paths: [],
    ...overrides
  };
}

suite("History Filter Engine", () => {
  test("parses single revisions and closed revision ranges", () => {
    assert.deepStrictEqual(parseRevisionRangeInput("18500"), {
      kind: "revision",
      label: "r18500",
      minRevision: 18500,
      maxRevision: 18500
    });
    assert.deepStrictEqual(parseRevisionRangeInput("r42"), {
      kind: "revision",
      label: "r42",
      minRevision: 42,
      maxRevision: 42
    });
    assert.deepStrictEqual(parseRevisionRangeInput("18500:18000"), {
      kind: "revision",
      label: "r18000..r18500",
      minRevision: 18000,
      maxRevision: 18500
    });
    assert.deepStrictEqual(parseRevisionRangeInput("r18000..r18500"), {
      kind: "revision",
      label: "r18000..r18500",
      minRevision: 18000,
      maxRevision: 18500
    });
    assert.deepStrictEqual(parseRevisionRangeInput("18000-18500"), {
      kind: "revision",
      label: "r18000..r18500",
      minRevision: 18000,
      maxRevision: 18500
    });

    assert.equal(parseRevisionRangeInput(""), undefined);
    assert.equal(parseRevisionRangeInput("0"), undefined);
    assert.equal(parseRevisionRangeInput("0..10"), undefined);
    assert.equal(parseRevisionRangeInput("abc"), undefined);
  });

  test("parses single dates, months, and closed date intervals", () => {
    const single = parseDateRangeInput("2024-05-15");
    assert.ok(single);
    assert.equal(single.label, "2024-05-15");
    assert.equal(single.startMs, new Date(2024, 4, 15, 0, 0, 0, 0).getTime());
    assert.equal(
      single.endMs,
      new Date(2024, 4, 15, 23, 59, 59, 999).getTime()
    );

    const leapFeb = parseDateRangeInput("2024-02");
    assert.ok(leapFeb);
    assert.equal(leapFeb.label, "2024-02");
    assert.equal(
      leapFeb.endMs,
      new Date(2024, 1, 29, 23, 59, 59, 999).getTime()
    );

    const reversed = parseDateRangeInput("2024-05-31..2024-05-01");
    assert.ok(reversed);
    assert.equal(reversed.label, "2024-05-01..2024-05-31");
    assert.equal(reversed.startMs, new Date(2024, 4, 1, 0, 0, 0, 0).getTime());
    assert.equal(
      reversed.endMs,
      new Date(2024, 4, 31, 23, 59, 59, 999).getTime()
    );

    assert.equal(parseDateRangeInput("2024-02-30"), undefined);
    assert.equal(parseDateRangeInput("2024-13-01"), undefined);
    assert.equal(parseDateRangeInput("invalid"), undefined);
  });

  test("creates Last 1 Day preset and default recent search range", () => {
    const now = new Date(2026, 11, 27, 0, 36, 0, 0);
    const range = createPresetDateRange("last1d", now);
    assert.equal(range.label, "Last 1 Day");
    assert.equal(range.endMs - range.startMs, 24 * 60 * 60 * 1000);
    assert.match(range.svnFrom, /^\{2026-12-27T00:36:01[+-]\d{4}\}$/);
    assert.match(range.svnTo, /^\{2026-12-26T00:36:00[+-]\d{4}\}$/);

    const recent = createDefaultSearchRange(now);
    assert.equal(recent.kind, "recent");
    assert.equal(recent.minCount, 500);
    assert.equal(recent.label, "Last 1 Day (min 500)");
    assert.equal(recent.endMs - recent.startMs, 24 * 60 * 60 * 1000);
  });

  test("matches unified keywords across message, author, and revision with multi-token AND", () => {
    const entry = makeEntry();

    assert.deepStrictEqual(tokenizeKeyword("  Alice   AUTH  "), [
      "alice",
      "auth"
    ]);
    assert.equal(matchesHistoryFilter(entry, { keyword: "oauth" }), true);
    assert.equal(matchesHistoryFilter(entry, { keyword: "ALICE" }), true);
    assert.equal(matchesHistoryFilter(entry, { keyword: "18500" }), true);
    assert.equal(matchesHistoryFilter(entry, { keyword: "r18500" }), true);
    assert.equal(
      matchesHistoryFilter(entry, { keyword: "alice token r185" }),
      true
    );
    assert.equal(
      matchesHistoryFilter(entry, { keyword: "alice missing" }),
      false
    );
  });

  test("enforces inclusive closed intervals for revision and date ranges", () => {
    const revRange = parseRevisionRangeInput("18000..18500")!;
    assert.equal(
      matchesHistoryFilter(makeEntry({ revision: "18000" }), {
        range: revRange
      }),
      true
    );
    assert.equal(
      matchesHistoryFilter(makeEntry({ revision: "18500" }), {
        range: revRange
      }),
      true
    );
    assert.equal(
      matchesHistoryFilter(makeEntry({ revision: "17999" }), {
        range: revRange
      }),
      false
    );
    assert.equal(
      matchesHistoryFilter(makeEntry({ revision: "18501" }), {
        range: revRange
      }),
      false
    );

    const start = new Date(2024, 4, 15, 0, 0, 0, 0);
    const end = new Date(2024, 4, 15, 23, 59, 59, 999);
    const dateRange = parseDateRangeInput("2024-05-15")!;
    assert.equal(
      matchesHistoryFilter(makeEntry({ date: start.toISOString() }), {
        range: dateRange
      }),
      true
    );
    assert.equal(
      matchesHistoryFilter(makeEntry({ date: end.toISOString() }), {
        range: dateRange
      }),
      true
    );
    assert.equal(
      matchesHistoryFilter(
        makeEntry({ date: new Date(start.getTime() - 1).toISOString() }),
        { range: dateRange }
      ),
      false
    );
    assert.equal(
      matchesHistoryFilter(
        makeEntry({ date: new Date(end.getTime() + 1).toISOString() }),
        { range: dateRange }
      ),
      false
    );
  });

  test("formats TreeView message and description summaries", () => {
    assert.equal(isHistoryFilterActive({}), false);
    assert.equal(formatHistoryFilterMessage({}), undefined);
    assert.equal(formatHistoryFilterDescription({}), undefined);

    const range = createAllHistoryRange();
    assert.equal(
      formatHistoryFilterMessage(
        { keyword: "alice auth", range },
        { matched: 3, loaded: 50 }
      ),
      'Keyword: "alice auth" · Range: All History · 3 / 50 matched'
    );
    assert.equal(
      formatHistoryFilterDescription(
        { keyword: "alice auth", range },
        { matched: 3, loaded: 50 }
      ),
      "3/50"
    );
    assert.equal(
      formatHistoryFilterMessage({ range }, { matched: 50, loaded: 50 }),
      "Range: All History · 50 loaded"
    );
    assert.equal(
      formatHistoryFilterDescription({ range }, { matched: 50, loaded: 50 }),
      "50"
    );
  });
});
