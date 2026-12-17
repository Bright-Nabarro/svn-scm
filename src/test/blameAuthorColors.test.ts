import * as assert from "assert";
import {
  addBlameAuthorColor,
  BLAME_AUTHOR_PALETTE
} from "../blameAuthorColors";

suite("file blame author colors", () => {
  test("assigns colors in first-appearance order and skips missing authors", () => {
    const colors = new Map<string, string>();
    for (const author of ["bob", undefined, "alice", "bob", "carol"]) {
      addBlameAuthorColor(colors, author);
    }

    assert.deepStrictEqual(
      [...colors],
      [
        ["bob", BLAME_AUTHOR_PALETTE[0]],
        ["alice", BLAME_AUTHOR_PALETTE[1]],
        ["carol", BLAME_AUTHOR_PALETTE[2]]
      ]
    );
  });

  test("cycles the palette", () => {
    const colors = new Map<string, string>();
    for (let index = 0; index < BLAME_AUTHOR_PALETTE.length + 1; index++) {
      addBlameAuthorColor(colors, `author-${index}`);
    }

    assert.strictEqual(colors.size, BLAME_AUTHOR_PALETTE.length + 1);
    assert.strictEqual(colors.get("author-0"), BLAME_AUTHOR_PALETTE[0]);
    assert.strictEqual(colors.get("author-9"), BLAME_AUTHOR_PALETTE[9]);
    assert.strictEqual(
      colors.get(`author-${BLAME_AUTHOR_PALETTE.length}`),
      BLAME_AUTHOR_PALETTE[0]
    );
  });
});
