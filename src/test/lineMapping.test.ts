import * as assert from "assert";
import { mapHistoricalLineToCurrent } from "../helpers/lineMapping";

suite("Historical Line Mapping", () => {
  test("tracks exact line shifted downward after insertions above", () => {
    const source = [
      "export function alpha() {",
      "  const total = 1;",
      "  return total;",
      "}"
    ].join("\n");
    const target = [
      "// header line 1",
      "// header line 2",
      "// header line 3",
      "export function alpha() {",
      "  const total = 1;",
      "  return total;",
      "}"
    ].join("\n");

    const mapped = mapHistoricalLineToCurrent(source, target, 1);
    assert.deepStrictEqual(mapped, { line: 4, exactMatch: true });
  });

  test("tracks exact line shifted upward after deletions above", () => {
    const source = [
      "// removed 1",
      "// removed 2",
      "export function beta() {",
      "  return computeBeta();",
      "}"
    ].join("\n");
    const target = [
      "export function beta() {",
      "  return computeBeta();",
      "}"
    ].join("\n");

    const mapped = mapHistoricalLineToCurrent(source, target, 3);
    assert.deepStrictEqual(mapped, { line: 1, exactMatch: true });
  });

  test("disambiguates duplicate lines using surrounding context", () => {
    const source = [
      "function first() {",
      "  validateFirst();",
      "  return true;",
      "}",
      "",
      "function second() {",
      "  validateSecond();",
      "  return true;",
      "}"
    ].join("\n");
    const target = [
      "// extra comment 1",
      "// extra comment 2",
      "function first() {",
      "  validateFirst();",
      "  return true;",
      "}",
      "",
      "function inserted() {",
      "  return true;",
      "}",
      "",
      "function second() {",
      "  validateSecond();",
      "  return true;",
      "}"
    ].join("\n");

    // Line 7 in source is `  return true;` inside `second()`.
    const mapped = mapHistoricalLineToCurrent(source, target, 7);
    assert.deepStrictEqual(mapped, { line: 13, exactMatch: true });
  });

  test("maps a modified cursor line via nearest reliable anchor and offset", () => {
    const source = [
      "export function processOrder(id: string) {",
      "  const order = loadOrder(id);",
      "  const price = order.amount * 1.0;",
      "  logOrder(order);",
      "  return price;",
      "}"
    ].join("\n");
    const target = [
      "// added banner 1",
      "// added banner 2",
      "// added banner 3",
      "// added banner 4",
      "export function processOrder(id: string) {",
      "  const order = loadOrder(id);",
      "  const price = order.amount * getTaxRate(order);",
      "  logOrder(order);",
      "  return price;",
      "}"
    ].join("\n");

    // Line 2 was rewritten; anchor line 1 shifted from 1 -> 5, so 2 -> 6.
    const mapped = mapHistoricalLineToCurrent(source, target, 2);
    assert.deepStrictEqual(mapped, { line: 6, exactMatch: false });
  });

  test("maps a blank line via nearest reliable anchor line", () => {
    const source = [
      "function stepOne() {",
      "  runOne();",
      "}",
      "",
      "function stepTwo() {",
      "  runTwo();",
      "}"
    ].join("\n");
    const target = [
      "// inserted 1",
      "// inserted 2",
      "function stepOne() {",
      "  runOne();",
      "}",
      "",
      "function stepTwo() {",
      "  runTwo();",
      "}"
    ].join("\n");

    // Line 3 is blank; nearest reliable anchor is `function stepTwo() {` at 4 -> 6.
    const mapped = mapHistoricalLineToCurrent(source, target, 3);
    assert.deepStrictEqual(mapped, { line: 5, exactMatch: false });
  });

  test("clamps safely when target file is completely rewritten and shorter", () => {
    const source = Array.from({ length: 30 }, (_, i) => `oldLine${i}();`).join(
      "\n"
    );
    const target = ["newOnlyLine1();", "newOnlyLine2();"].join("\n");

    const mapped = mapHistoricalLineToCurrent(source, target, 25);
    assert.deepStrictEqual(mapped, { line: 1, exactMatch: false });
  });

  test("handles empty source and target gracefully", () => {
    assert.deepStrictEqual(mapHistoricalLineToCurrent("", "", 5), {
      line: 0,
      exactMatch: false
    });
  });
});
