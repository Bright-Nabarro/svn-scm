import * as assert from "assert";
import {
  addBlameAuthorColor,
  BLAME_AUTHOR_PALETTE,
  buildBlameAuthorColors
} from "../blameAuthorColors";
import { SvnBlameLine } from "../parser/blameParser";

function line(
  lineNumber: number,
  author: string | undefined,
  revision = String(lineNumber)
): SvnBlameLine {
  return {
    line: lineNumber,
    revision,
    author,
    date: `2025-01-0${(lineNumber % 9) + 1}T00:00:00Z`
  };
}

suite("file blame author colors", () => {
  test("assigns colors in order of first author appearance", () => {
    const colors = buildBlameAuthorColors([
      line(1, "bob"),
      line(2, "alice"),
      line(3, "bob"),
      line(4, "carol")
    ]);

    assert.deepStrictEqual(
      [...colors],
      [
        ["bob", BLAME_AUTHOR_PALETTE[0]],
        ["alice", BLAME_AUTHOR_PALETTE[1]],
        ["carol", BLAME_AUTHOR_PALETTE[2]]
      ]
    );
  });

  test("ignores date and revision when assigning author colors", () => {
    const first = buildBlameAuthorColors([
      line(1, "alice", "1"),
      line(2, "bob", "2")
    ]);
    const second = buildBlameAuthorColors([
      line(1, "alice", "200"),
      line(2, "bob", "1")
    ]);

    assert.deepStrictEqual(
      [...first].map(([author, color]) => [author, color]),
      [...second].map(([author, color]) => [author, color])
    );
  });

  test("skips missing authors and cycles the palette", () => {
    const lines: SvnBlameLine[] = [];
    for (let index = 0; index < BLAME_AUTHOR_PALETTE.length + 1; index++) {
      lines.push(line(index + 1, `author-${index}`));
    }
    lines.splice(1, 0, line(2, undefined));

    const colors = buildBlameAuthorColors(lines);

    assert.strictEqual(colors.size, BLAME_AUTHOR_PALETTE.length + 1);
    assert.strictEqual(colors.get("author-0"), BLAME_AUTHOR_PALETTE[0]);
    assert.strictEqual(colors.get("author-9"), BLAME_AUTHOR_PALETTE[9]);
    assert.strictEqual(
      colors.get(`author-${BLAME_AUTHOR_PALETTE.length}`),
      BLAME_AUTHOR_PALETTE[0]
    );
  });

  test("assigns colors as authors are added incrementally", () => {
    const colors = new Map<string, string>();

    addBlameAuthorColor(colors, "bob");
    addBlameAuthorColor(colors, "alice");
    addBlameAuthorColor(colors, "bob");

    assert.deepStrictEqual(
      [...colors],
      [
        ["bob", BLAME_AUTHOR_PALETTE[0]],
        ["alice", BLAME_AUTHOR_PALETTE[1]]
      ]
    );
  });
});
