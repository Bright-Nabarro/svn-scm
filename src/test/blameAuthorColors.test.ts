import * as assert from "assert";
import {
  BLAME_AUTHOR_PALETTE,
  BlameAuthorLine,
  buildBlameAuthorColors
} from "../blameAuthorColors";

function contiguousLines(
  authors: ReadonlyArray<string | undefined>
): BlameAuthorLine[] {
  return authors.map((author, index) => ({
    line: index + 1,
    author
  }));
}

suite("file blame author colors", () => {
  test("assigns distinct colors in first-appearance order and skips empty authors", () => {
    const colors = buildBlameAuthorColors(
      contiguousLines(["bob", undefined, "", "alice", "bob", "carol"])
    );

    assert.deepStrictEqual(
      [...colors],
      [
        ["bob", BLAME_AUTHOR_PALETTE[0]],
        ["alice", BLAME_AUTHOR_PALETTE[1]],
        ["carol", BLAME_AUTHOR_PALETTE[2]]
      ]
    );
  });

  test("returns an empty map for empty lines or empty palette", () => {
    assert.strictEqual(buildBlameAuthorColors([]).size, 0);
    assert.strictEqual(
      buildBlameAuthorColors(contiguousLines(["alice", "bob"]), []).size,
      0
    );
  });

  test("cycles the palette when wrapped authors are not adjacent", () => {
    const authors = Array.from(
      { length: BLAME_AUTHOR_PALETTE.length + 1 },
      (_unused, index) => `author-${index}`
    );
    const colors = buildBlameAuthorColors(contiguousLines(authors));

    assert.strictEqual(colors.size, BLAME_AUTHOR_PALETTE.length + 1);
    assert.strictEqual(colors.get("author-0"), BLAME_AUTHOR_PALETTE[0]);
    assert.strictEqual(colors.get("author-9"), BLAME_AUTHOR_PALETTE[9]);
    assert.strictEqual(
      colors.get(`author-${BLAME_AUTHOR_PALETTE.length}`),
      BLAME_AUTHOR_PALETTE[0]
    );
  });

  test("avoids adjacent color conflicts when wrapping past the palette size", () => {
    const authors = Array.from(
      { length: BLAME_AUTHOR_PALETTE.length + 1 },
      (_unused, index) => `author-${index}`
    );
    const wrappedAuthor = `author-${BLAME_AUTHOR_PALETTE.length}`;
    // author-10 first appears adjacent to author-9, then later touches author-0.
    const lines = contiguousLines([...authors, "author-0"]);
    const colors = buildBlameAuthorColors(lines);

    assert.strictEqual(colors.get("author-0"), BLAME_AUTHOR_PALETTE[0]);
    assert.strictEqual(colors.get("author-9"), BLAME_AUTHOR_PALETTE[9]);
    assert.strictEqual(colors.get(wrappedAuthor), BLAME_AUTHOR_PALETTE[1]);

    for (let index = 1; index < lines.length; index++) {
      const previous = lines[index - 1].author;
      const current = lines[index].author;
      if (previous && current && previous !== current) {
        assert.notStrictEqual(colors.get(previous), colors.get(current));
      }
    }
  });

  test("does not connect authors separated by empty authors or line gaps", () => {
    const palette = ["#AAA", "#BBB"];

    const adjacent = buildBlameAuthorColors(
      contiguousLines(["alice", "bob", "alice", "carol"]),
      palette
    );
    assert.strictEqual(adjacent.get("alice"), "#AAA");
    assert.strictEqual(adjacent.get("bob"), "#BBB");
    assert.strictEqual(adjacent.get("carol"), "#BBB");

    const separatedByEmpty = buildBlameAuthorColors(
      contiguousLines(["alice", "bob", "alice", undefined, "carol"]),
      palette
    );
    assert.strictEqual(separatedByEmpty.get("carol"), "#AAA");

    const separatedByLineGap = buildBlameAuthorColors(
      [
        { line: 1, author: "alice" },
        { line: 2, author: "bob" },
        { line: 3, author: "alice" },
        { line: 5, author: "carol" }
      ],
      palette
    );
    assert.strictEqual(separatedByLineGap.get("carol"), "#AAA");
  });

  test("picks the least-conflicting color when all palette colors are taken by neighbors", () => {
    const palette = ["#AAA", "#BBB"];

    // carol gets #AAA (adjacent only to bob); dave touches alice (#AAA),
    // carol (#AAA), and bob (#BBB) once each, so #BBB has fewer conflicts.
    const multiNeighbor = buildBlameAuthorColors(
      contiguousLines([
        "alice",
        "bob",
        "carol",
        undefined,
        "dave",
        "alice",
        undefined,
        "dave",
        "carol",
        undefined,
        "dave",
        "bob"
      ]),
      palette
    );
    assert.strictEqual(multiNeighbor.get("alice"), "#AAA");
    assert.strictEqual(multiNeighbor.get("bob"), "#BBB");
    assert.strictEqual(multiNeighbor.get("carol"), "#AAA");
    assert.strictEqual(multiNeighbor.get("dave"), "#BBB");

    // carol touches alice (#AAA) across 3 boundaries and bob (#BBB) across 1 boundary.
    const weightedBoundaries = buildBlameAuthorColors(
      contiguousLines([
        "alice",
        "bob",
        "carol",
        "alice",
        "carol",
        "alice",
        "alice"
      ]),
      palette
    );
    assert.strictEqual(weightedBoundaries.get("carol"), "#BBB");
  });

  test("picks the least-conflicting color on the default 10-color palette when exhausted", () => {
    const authors = Array.from(
      { length: BLAME_AUTHOR_PALETTE.length },
      (_unused, index) => `author-${index}`
    );
    const sequence: Array<string | undefined> = [...authors];
    const extra = "author-extra";

    // Make `extra` touch every existing author twice except author-7 (once).
    for (let index = 0; index < authors.length; index++) {
      const touches = index === 7 ? 1 : 2;
      for (let count = 0; count < touches; count++) {
        sequence.push(undefined, extra, authors[index]);
      }
    }

    const colors = buildBlameAuthorColors(contiguousLines(sequence));
    assert.strictEqual(colors.get("author-7"), BLAME_AUTHOR_PALETTE[7]);
    assert.strictEqual(colors.get(extra), BLAME_AUTHOR_PALETTE[7]);
  });

  test("balances palette reuse when multiple colors have zero conflicts", () => {
    const palette = ["#AAA", "#BBB"];
    const colors = buildBlameAuthorColors(
      contiguousLines(["alice", "bob", "carol", undefined, "dave"]),
      palette
    );

    assert.strictEqual(colors.get("alice"), "#AAA");
    assert.strictEqual(colors.get("bob"), "#BBB");
    assert.strictEqual(colors.get("carol"), "#AAA");
    // #AAA is used twice and #BBB once, so isolated dave balances onto #BBB.
    assert.strictEqual(colors.get("dave"), "#BBB");
  });
});
