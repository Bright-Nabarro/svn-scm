import * as assert from "assert";
import {
  blameAuthorBackgroundOpacity,
  blameAuthorPalette,
  blameAuthorSeparator,
  blameColumnWidth,
  blameCompactConsecutiveLines,
  blameIgnoreWhitespace,
  blameInline,
  blameWhitespaceArgs,
  boundedInteger,
  DEFAULT_BLAME_AUTHOR_BACKGROUND_OPACITY,
  DEFAULT_BLAME_AUTHOR_SEPARATOR,
  DEFAULT_BLAME_COLUMN_WIDTH,
  logLimit,
  matchLayout,
  remoteIntervalSeconds
} from "../helpers/settingValues";

suite("Setting runtime validation", () => {
  test("unsafe timer values cannot become rapid polling", () => {
    for (const value of [
      -1,
      0.1,
      NaN,
      Infinity,
      "300",
      null,
      undefined,
      2147484
    ]) {
      assert.strictEqual(remoteIntervalSeconds(value), 0);
    }
    assert.strictEqual(remoteIntervalSeconds(0), 0);
    assert.strictEqual(remoteIntervalSeconds(2147483), 2147483);
    assert.strictEqual(remoteIntervalSeconds(300), 300);
  });
  test("log and discovery bounds use safe defaults", () => {
    for (const value of [0, -1, 1.5, "50", NaN, Infinity, 1001])
      assert.strictEqual(logLimit(value), 50);
    assert.strictEqual(logLimit(1000), 1000);
    assert.strictEqual(logLimit(1), 1);
    assert.strictEqual(boundedInteger(-1, 4, 0, 100), 4);
    assert.strictEqual(boundedInteger(0, 4, 0, 100), 0);
  });
  test("disabled, malformed and invalid-capture layouts cannot throw", () => {
    for (const regex of [null, undefined, "[", "(", 3, ""])
      assert.strictEqual(matchLayout("tags/a/b", regex, 1), undefined);
    for (const group of [0, -1, 1.5, "1", NaN, 101, 3])
      assert.strictEqual(
        matchLayout("tags/a/b", "tags/([^/]+)/([^/]+)", group),
        undefined
      );
    assert.deepStrictEqual(
      matchLayout("https://host/tags/a/b", "tags/([^/]+)/([^/]+)", 2),
      { name: "b", path: "tags/a/b" }
    );
  });
  test("blame author separator falls back safely for non-string values", () => {
    for (const value of [null, undefined, 0, false, {}, []]) {
      assert.strictEqual(
        blameAuthorSeparator(value),
        DEFAULT_BLAME_AUTHOR_SEPARATOR
      );
    }
    assert.strictEqual(blameAuthorSeparator(""), "");
    assert.strictEqual(blameAuthorSeparator("@"), "@");
    assert.strictEqual(blameAuthorSeparator("."), ".");
  });
  test("blame display and whitespace settings enforce safe bounds and defaults", () => {
    for (const value of [11, 81, 20.5, "26", null, undefined, NaN]) {
      assert.strictEqual(blameColumnWidth(value), DEFAULT_BLAME_COLUMN_WIDTH);
    }
    assert.strictEqual(blameColumnWidth(12), 12);
    assert.strictEqual(blameColumnWidth(40), 40);
    assert.strictEqual(blameColumnWidth(80), 80);

    assert.strictEqual(blameCompactConsecutiveLines(true), true);
    assert.strictEqual(blameCompactConsecutiveLines(false), false);
    assert.strictEqual(blameCompactConsecutiveLines("true"), false);

    assert.strictEqual(blameInline(true), true);
    assert.strictEqual(blameInline(false), false);
    assert.strictEqual(blameInline(undefined), true);
    assert.strictEqual(blameInline("false"), true);

    for (const value of [-0.1, 1.1, NaN, Infinity, "0.2", null, undefined]) {
      assert.strictEqual(
        blameAuthorBackgroundOpacity(value),
        DEFAULT_BLAME_AUTHOR_BACKGROUND_OPACITY
      );
    }
    assert.strictEqual(blameAuthorBackgroundOpacity(0), 0);
    assert.strictEqual(blameAuthorBackgroundOpacity(0.5), 0.5);
    assert.strictEqual(blameAuthorBackgroundOpacity(1), 1);

    assert.strictEqual(blameAuthorPalette(null), undefined);
    assert.strictEqual(blameAuthorPalette([]), undefined);
    assert.strictEqual(blameAuthorPalette(["red", "#fff", 123]), undefined);
    assert.deepStrictEqual(
      blameAuthorPalette([" #112233 ", "bad", "#aabbcc"]),
      ["#112233", "#aabbcc"]
    );

    assert.strictEqual(blameIgnoreWhitespace("all"), "all");
    assert.strictEqual(blameIgnoreWhitespace("eol"), "eol");
    assert.strictEqual(blameIgnoreWhitespace("none"), "none");
    assert.strictEqual(blameIgnoreWhitespace("invalid"), "all");
    assert.deepStrictEqual(blameWhitespaceArgs("all"), [
      "-x",
      "-w --ignore-eol-style"
    ]);
    assert.deepStrictEqual(blameWhitespaceArgs("eol"), [
      "-x",
      "--ignore-eol-style"
    ]);
    assert.deepStrictEqual(blameWhitespaceArgs("none"), []);
  });
});
