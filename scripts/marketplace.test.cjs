"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");

const workflow = readFileSync(
  join(__dirname, "../.github/workflows/release.yml"),
  "utf8"
);
const job = workflow.slice(workflow.indexOf("\n  marketplace:"));

test("only the tagged Marketplace job requests OIDC", () => {
  assert.equal(workflow.match(/id-token: write/g)?.length, 1);
  assert.match(job, /needs: release/);
  assert.match(job, /github.repository == 'Bright-Nabarro\/svn-scm'/);
  assert.match(job, /startsWith\(github.ref, 'refs\/tags\/v'\)/);
  assert.match(job, /id-token: write/);
  assert.doesNotMatch(job, /contents: write|actions\/checkout|VSCE_PAT/);
});

test("verify the release asset before publishing it without rebuilding", () => {
  assert.match(job, /needs\.release\.outputs\.sha256/);
  assert.match(
    job,
    /gh release download .*--pattern "\$VSIX"[\s\S]*sha256sum --check --strict[\s\S]*vsce publish --oidc --packagePath "\$VSIX"/
  );
  assert.doesNotMatch(job, /vsce package|--skip-duplicate/);
});
