import * as assert from "assert";
import { canBlameStatus } from "../blameEligibility";
import { Status } from "../common/types";

suite("blame eligibility", () => {
  test("rejects statuses without committed history", () => {
    for (const status of [
      Status.ADDED,
      Status.UNVERSIONED,
      Status.IGNORED,
      Status.REPLACED
    ]) {
      assert.strictEqual(canBlameStatus(status), false, status);
    }
  });

  test("allows versioned working-copy statuses", () => {
    for (const status of [
      Status.NORMAL,
      Status.MODIFIED,
      Status.CONFLICTED,
      Status.MERGED
    ]) {
      assert.strictEqual(canBlameStatus(status), true, status);
    }
  });

  test("rejects a missing status", () => {
    assert.strictEqual(canBlameStatus(null), false);
    assert.strictEqual(canBlameStatus(undefined), false);
  });
});
