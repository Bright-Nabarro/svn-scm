import * as assert from "assert";
import * as path from "path";
import { Uri } from "vscode";
import {
  ConstructorPolicy,
  ICpOptions,
  ISvnInfo,
  ISvnOptions
} from "../common/types";
import { parseStatusXml } from "../parser/statusParser";
import { Svn, svnErrorCodes } from "../svn";
import SvnError from "../svnError";
import { Repository } from "../svnRepository";
import { fixPathSeparator } from "../util";

suite("Svn Repository Tests", () => {
  let svn: Svn | null;
  const options = {
    svnPath: "svn",
    version: "1.9"
  } as ISvnOptions;

  const info: ISvnInfo = {
    kind: "dir",
    path: ".",
    revision: "42",
    url: "https://example.test/svn/project/trunk",
    relativeUrl: "^/trunk",
    repository: {
      root: "https://example.test/svn/project",
      uuid: "test-repository-uuid"
    },
    wcInfo: {
      wcrootAbspath: "/wc",
      uuid: "test-working-copy-uuid"
    },
    commit: {
      revision: "42",
      author: "tester",
      date: "2026-09-10T00:00:00.000000Z"
    }
  };

  suiteSetup(async () => {
    // svn = new Svn(options);
  });

  suiteTeardown(() => {
    svn = null;
  });

  test("Test getStatus", async () => {
    svn = new Svn(options);
    const repository = await new Repository(
      svn,
      "/tmp",
      "/tpm",
      ConstructorPolicy.LateInit
    );
    repository.exec = async (_args: string[], _options?: ICpOptions) => {
      return {
        exitCode: 1,
        stderr: "",
        stdout: `<?xml version="1.0" encoding="UTF-8"?> <status> <target path="."> <entry path="test.php"> <wc-status item="modified" revision="19" props="none"> <commit revision="19"> <author>chris</author> <date>2018-09-06T17:26:59.815389Z</date> </commit> </wc-status> </entry> <entry path="newfiletester.php"> <wc-status item="modified" revision="19" props="none"> <commit revision="19"> <author>chris</author> <date>2018-09-06T17:26:59.815389Z</date> </commit> </wc-status> </entry> <entry path="added.php"> <wc-status item="unversioned" props="none"> </wc-status> </entry> <against revision="19"/> </target> </status>`
      };
    };

    const status = await repository.getStatus({});

    assert.equal(status[0].path, "test.php");
    assert.equal(status[1].path, "newfiletester.php");
    assert.equal(status[2].path, "added.php");
  });

  test("show and showBuffer share local revision target resolution", async () => {
    svn = new Svn(options);
    const workspaceRoot = path.resolve("show-target");
    const file = path.join(workspaceRoot, "nested", "file.txt");
    const repository = await new Repository(
      svn,
      workspaceRoot,
      workspaceRoot,
      ConstructorPolicy.LateInit
    );
    repository.getInfo = async () => info;

    const calls: string[][] = [];
    repository.exec = async args => {
      calls.push(args);
      return { exitCode: 0, stderr: "", stdout: "text" };
    };
    repository.execBuffer = async args => {
      calls.push(args);
      return {
        exitCode: 0,
        stderr: "",
        stdout: Buffer.from("raw")
      };
    };

    assert.equal(await repository.show(file, "42"), "text");
    assert.deepEqual(
      await repository.showBuffer(file, "42"),
      Buffer.from("raw")
    );
    assert.deepEqual(calls, [
      ["cat", "-r", "42", `${info.url}/nested/file.txt`],
      ["cat", "-r", "42", `${info.url}/nested/file.txt`]
    ]);
  });

  test("log preserves explicit working-copy paths and repository URLs", async () => {
    svn = new Svn(options);
    const workspaceRoot = path.resolve("log-target");
    const repository = await new Repository(
      svn,
      workspaceRoot,
      workspaceRoot,
      ConstructorPolicy.LateInit
    );
    const calls: string[][] = [];
    repository.exec = async args => {
      calls.push(args);
      return { exitCode: 0, stderr: "", stdout: "<log></log>" };
    };

    const file = Uri.file(path.join(workspaceRoot, "user@host.txt"));
    const remote = Uri.parse("file:///svn/project/file.txt");
    await repository.log("HEAD", "0", 10, file.fsPath);
    await repository.log("HEAD", "0", 10, remote.toString(true));

    assert.deepEqual(calls, [
      ["log", "-r", "HEAD:0", "--limit=10", "--xml", "-v", `${file.fsPath}@`],
      [
        "log",
        "-r",
        "HEAD:0",
        "--limit=10",
        "--xml",
        "-v",
        remote.toString(true)
      ]
    ]);
  });

  test("reads svn:ignore through XML without trimming patterns", async () => {
    svn = new Svn(options);
    const repository = await new Repository(
      svn,
      "/tmp",
      "/tmp",
      ConstructorPolicy.LateInit
    );
    repository.exec = async args => {
      assert.deepStrictEqual(args, [
        "propget",
        "svn:ignore",
        "--xml",
        "folder"
      ]);
      return {
        exitCode: 0,
        stderr: "",
        stdout:
          '<properties><target path="folder"><property name="svn:ignore">  spaced pattern  \na&amp;b</property></target></properties>'
      };
    };

    assert.deepStrictEqual(await repository.getCurrentIgnore("/tmp/folder"), [
      "  spaced pattern  ",
      "a&b"
    ]);
  });

  test("returns no ignores only when the property is absent", async () => {
    svn = new Svn(options);
    const repository = await new Repository(
      svn,
      "/tmp",
      "/tmp",
      ConstructorPolicy.LateInit
    );
    repository.exec = async () => {
      throw new SvnError({ svnErrorCode: svnErrorCodes.PropertyNotFound });
    };

    assert.deepStrictEqual(await repository.getCurrentIgnore("/tmp"), []);
  });

  test("propagates svn:ignore parse failures", async () => {
    svn = new Svn(options);
    const repository = await new Repository(
      svn,
      "/tmp",
      "/tmp",
      ConstructorPolicy.LateInit
    );
    repository.exec = async () => ({
      exitCode: 0,
      stderr: "",
      stdout: "<malformed"
    });

    await assert.rejects(repository.getCurrentIgnore("/tmp"));
  });

  test("Resolves external repository UUID only when requested", async () => {
    svn = new Svn(options);
    const repository = await new Repository(
      svn,
      "/tmp",
      "/tmp",
      ConstructorPolicy.LateInit
    );
    repository.exec = async (_args: string[], _options?: ICpOptions) => ({
      exitCode: 0,
      stderr: "",
      stdout: `<?xml version="1.0" encoding="UTF-8"?>
        <status>
          <target path=".">
            <entry path="external-a">
              <wc-status item="external" props="none" />
            </entry>
            <entry path="external-b">
              <wc-status item="external" props="none" />
            </entry>
          </target>
        </status>`
    });

    let getInfoCalls = 0;
    repository.getInfo = async () => {
      getInfoCalls += 1;
      return info;
    };

    const defaultStatus = await repository.getStatus({});
    assert.equal(getInfoCalls, 0);
    assert.equal(defaultStatus[0].repositoryUuid, undefined);
    assert.equal(defaultStatus[1].repositoryUuid, undefined);

    const resolvedStatus = await repository.getStatus({
      resolveExternalRepositoryUuid: true
    });
    assert.equal(getInfoCalls, 2);
    assert.equal(resolvedStatus[0].repositoryUuid, info.repository.uuid);
    assert.equal(resolvedStatus[1].repositoryUuid, info.repository.uuid);
  });

  test("Test multiple status targets", async () => {
    const status = await parseStatusXml(`<?xml version="1.0" encoding="UTF-8"?>
      <status>
        <target path="first.cpp">
          <entry path="first.cpp">
            <wc-status item="modified" revision="19" props="none" />
          </entry>
        </target>
        <target path="second.cpp">
          <entry path="second.cpp">
            <wc-status item="modified" revision="19" props="none" />
          </entry>
        </target>
      </status>`);

    assert.equal(status.length, 2);
    assert.equal(status[0].path, "first.cpp");
    assert.equal(status[1].path, "second.cpp");
  });

  test("Update accepts multiple explicit working-copy targets", async () => {
    svn = new Svn(options);
    const workspaceRoot = path.resolve("update-targets");
    const repository = await new Repository(
      svn,
      workspaceRoot,
      workspaceRoot,
      ConstructorPolicy.LateInit
    );
    const targets = [
      path.join(workspaceRoot, "one"),
      path.join(workspaceRoot, "two")
    ];
    let args: string[] = [];
    repository.exec = async commandArgs => {
      args = commandArgs;
      return { exitCode: 0, stderr: "", stdout: "Updated to revision 42.\n" };
    };

    assert.equal(
      await repository.update(true, targets),
      "Updated to revision 42."
    );
    assert.deepEqual(args, ["update", "--ignore-externals", ...targets]);
  });

  test("Reuses repository root info when opening", async () => {
    svn = new Svn(options);
    let execCalls = 0;

    (svn as any).exec = async () => {
      execCalls += 1;
      return {
        exitCode: 0,
        stderr: "",
        stdout: `<?xml version="1.0" encoding="UTF-8"?>
          <info>
            <entry kind="dir" path="." revision="42">
              <url>https://example.test/svn/project/trunk</url>
              <relative-url>^/trunk</relative-url>
              <repository>
                <root>https://example.test/svn/project</root>
                <uuid>test-repository-uuid</uuid>
              </repository>
              <wc-info>
                <wcroot-abspath>/wc</wcroot-abspath>
              </wc-info>
              <commit revision="42">
                <author>tester</author>
                <date>2026-09-10T00:00:00.000000Z</date>
              </commit>
            </entry>
          </info>`
      };
    };

    const root = await svn.getRepositoryRoot("/wc");
    const repository = await svn.open(root, "/wc");

    assert.equal(execCalls, 1);
    assert.equal(repository.info.url, info.url);
  });

  test("Reuses initial repository info across Windows casing variants", async function () {
    if (process.platform !== "win32") this.skip();

    svn = new Svn(options);
    let execCalls = 0;
    (svn as any).exec = async () => {
      execCalls += 1;
      return {
        exitCode: 0,
        stderr: "",
        stdout: `<?xml version="1.0" encoding="UTF-8"?>
          <info>
            <entry kind="dir" path="." revision="42">
              <url>https://example.test/svn/project/trunk</url>
              <relative-url>^/trunk</relative-url>
              <repository>
                <root>https://example.test/svn/project</root>
                <uuid>test-repository-uuid</uuid>
              </repository>
              <wc-info>
                <wcroot-abspath>C:\\Work\\Project</wcroot-abspath>
              </wc-info>
              <commit revision="42">
                <author>tester</author>
                <date>2026-09-10T00:00:00.000000Z</date>
              </commit>
            </entry>
          </info>`
      };
    };

    const root = await svn.getRepositoryRoot("C:\\Work\\Project");
    const repository = await svn.open(root, "c:\\work\\project");

    assert.equal(execCalls, 1);
    assert.equal(repository.info.url, info.url);
  });

  test("Gets current branch from loaded repository info", async () => {
    svn = new Svn(options);
    const repository = await new Repository(
      svn,
      "/wc",
      "/wc",
      ConstructorPolicy.LateInit,
      info
    );
    let getInfoCalls = 0;

    (repository as any).getInfo = async () => {
      getInfoCalls += 1;
      return info;
    };

    await repository.getCurrentBranch();

    assert.equal(getInfoCalls, 0);
  });

  test("Skips info execution when its owner is already inactive", async () => {
    const repository = await new Repository(
      new Svn(options),
      "/wc",
      "/wc",
      ConstructorPolicy.LateInit,
      info
    );
    let calls = 0;
    repository.exec = async () => {
      calls++;
      throw new Error("must not execute");
    };
    repository.setInfoOwner(() => false);
    await repository.updateInfo();
    assert.equal(calls, 0);
    assert.strictEqual(repository.info, info);
  });

  test("Rejects stale info results without replacing the previous cache", async () => {
    const repository = await new Repository(
      new Svn(options),
      "/wc",
      "/wc",
      ConstructorPolicy.LateInit,
      info
    );
    let active = true;
    let finish!: () => void;
    let markStarted!: () => void;
    const started = new Promise<void>(resolve => {
      markStarted = resolve;
    });
    repository.exec = async () => {
      markStarted();
      await new Promise<void>(resolve => {
        finish = resolve;
      });
      return {
        exitCode: 0,
        stderr: "",
        stdout:
          '<info><entry kind="dir" path="." revision="43"><url>https://example.test/svn/project/trunk</url></entry></info>'
      };
    };
    repository.setInfoOwner(() => active);
    const refresh = repository.updateInfo();
    await started;
    active = false;
    finish();
    await refresh;
    assert.strictEqual(repository.info, info);
  });

  test("Accepts refreshed info while its owner remains active", async () => {
    const repository = await new Repository(
      new Svn(options),
      "/wc",
      "/wc",
      ConstructorPolicy.LateInit,
      info
    );
    repository.exec = async () => ({
      exitCode: 0,
      stderr: "",
      stdout:
        '<info><entry kind="dir" path="." revision="43"><url>https://example.test/svn/project/trunk</url></entry></info>'
    });
    repository.setInfoOwner(() => true);
    await repository.updateInfo();
    assert.equal(repository.info.revision, "43");
  });

  for (const firstFails of [false, true]) {
    test(`Serializes info reads and recovers after failure=${firstFails}`, async () => {
      const repository = await new Repository(
        new Svn(options),
        "/wc",
        "/wc",
        ConstructorPolicy.LateInit,
        info
      );
      let calls = 0;
      let finish!: () => void;
      let finishSecond!: () => void;
      let markStarted!: () => void;
      let markSecondStarted!: () => void;
      const started = new Promise<void>(resolve => {
        markStarted = resolve;
      });
      const secondStarted = new Promise<void>(resolve => {
        markSecondStarted = resolve;
      });
      repository.exec = async () => {
        const call = ++calls;
        if (call === 1) {
          markStarted();
          await new Promise<void>(resolve => {
            finish = resolve;
          });
          if (firstFails) throw new Error("first read failed");
        } else {
          markSecondStarted();
          await new Promise<void>(resolve => {
            finishSecond = resolve;
          });
        }
        return {
          exitCode: 0,
          stderr: "",
          stdout: `<info><entry kind="dir" path="." revision="${42 + call}"><url>https://example.test/svn/project/trunk</url></entry></info>`
        };
      };
      const first = repository.updateInfo();
      const checkedFirst = firstFails
        ? assert.rejects(first, /first read failed/)
        : first;
      await started;
      const second = repository.updateInfo();
      await Promise.resolve();
      assert.equal(calls, 1);
      finish();
      await secondStarted;
      assert.strictEqual(repository.info, info);
      assert.equal(repository.isInfoCurrent, false);
      finishSecond();
      await checkedFirst;
      await second;
      assert.equal(calls, 2);
      assert.equal(repository.info.revision, "44");
    });
  }

  test("Skips a queued info read if its owner was disposed while waiting", async () => {
    const repository = await new Repository(
      new Svn(options),
      "/wc",
      "/wc",
      ConstructorPolicy.LateInit,
      info
    );
    let active = true;
    let calls = 0;
    let finish!: () => void;
    let markStarted!: () => void;
    const started = new Promise<void>(resolve => {
      markStarted = resolve;
    });
    repository.exec = async () => {
      calls++;
      markStarted();
      await new Promise<void>(resolve => {
        finish = resolve;
      });
      return {
        exitCode: 0,
        stderr: "",
        stdout:
          '<info><entry kind="dir" path="." revision="43"><url>https://example.test/svn/project/trunk</url></entry></info>'
      };
    };
    repository.setInfoOwner(() => active);
    const first = repository.updateInfo();
    await started;
    const second = repository.updateInfo();
    active = false;
    finish();
    await Promise.all([first, second]);
    assert.equal(calls, 1);
    assert.strictEqual(repository.info, info);
  });

  test("Refreshes repository info after switching branch", async () => {
    svn = new Svn(options);
    const repository = await new Repository(
      svn,
      "/wc",
      "/wc",
      ConstructorPolicy.LateInit,
      info
    );
    let updateInfoCalls = 0;

    (repository as any).getRepoUrl = async () => info.repository.root;
    (repository as any).exec = async () => ({
      exitCode: 0,
      stderr: "",
      stdout: ""
    });
    (repository as any).updateInfo = async () => {
      updateInfoCalls += 1;
    };

    await repository.switchBranch("branches/next");

    assert.equal(updateInfoCalls, 1);
  });

  test("Test rename", async () => {
    svn = new Svn(options);
    const repository = await new Repository(
      svn,
      "/tmp",
      "/tpm",
      ConstructorPolicy.LateInit
    );
    repository.exec = async (args: string[], _options?: ICpOptions) => {
      assert.equal(args[0].includes("rename"), true);
      assert.equal(args[1].includes("test.php"), true);
      assert.equal(args[2].includes("tester.php"), true);

      return {
        exitCode: 1,
        stderr: "",
        stdout: `
        A         test.php
        D         tester.php
        `
      };
    };

    await repository.rename("test.php", "tester.php");
  });

  test("blameLog runs svn log for numeric revisions with peg-escaped targets", async () => {
    svn = new Svn(options);
    const workspaceRoot = path.resolve("blame-log-target");
    const file = path.join(workspaceRoot, "nested", "user@host.txt");
    const repository = await new Repository(
      svn,
      workspaceRoot,
      workspaceRoot,
      ConstructorPolicy.LateInit
    );
    const controller = new AbortController();
    const calls: Array<{ args: string[]; options?: ICpOptions }> = [];
    repository.exec = async (args, execOptions) => {
      calls.push({ args, options: execOptions });
      return {
        exitCode: 0,
        stderr: "",
        stdout: `<?xml version="1.0" encoding="UTF-8"?>
          <log>
            <logentry revision="42">
              <author>alice</author>
              <date>2026-09-10T12:00:00.000000Z</date>
              <msg>Summary line\n\nDetailed explanation</msg>
            </logentry>
          </log>`
      };
    };

    const entry = await repository.blameLog(file, "42", controller.signal);

    assert.equal(calls.length, 1);
    assert.deepStrictEqual(calls[0].args, [
      "log",
      "--xml",
      "-r",
      "42",
      `${path.join("nested", "user@host.txt")}@`
    ]);
    assert.strictEqual(calls[0].options?.logReason, "blame-log");
    assert.strictEqual(calls[0].options?.signal, controller.signal);
    assert.strictEqual(entry?.revision, "42");
    assert.strictEqual(entry?.author, "alice");
    assert.strictEqual(entry?.msg, "Summary line\n\nDetailed explanation");
  });

  test("blameLog skips non-numeric revisions without invoking svn", async () => {
    svn = new Svn(options);
    const workspaceRoot = path.resolve("blame-log-skip");
    const file = path.join(workspaceRoot, "file.txt");
    const repository = await new Repository(
      svn,
      workspaceRoot,
      workspaceRoot,
      ConstructorPolicy.LateInit
    );
    let execCalls = 0;
    repository.exec = async () => {
      execCalls += 1;
      throw new Error("must not invoke svn for non-numeric revisions");
    };

    for (const revision of ["-", "", "HEAD", "42a", "\\d"]) {
      assert.strictEqual(
        await repository.blameLog(file, revision),
        undefined,
        `revision ${JSON.stringify(revision)}`
      );
    }
    assert.strictEqual(execCalls, 0);
  });

  test("blameLog handles empty commit messages and empty log XML", async () => {
    svn = new Svn(options);
    const workspaceRoot = path.resolve("blame-log-empty");
    const file = path.join(workspaceRoot, "file.txt");
    const repository = await new Repository(
      svn,
      workspaceRoot,
      workspaceRoot,
      ConstructorPolicy.LateInit
    );

    repository.exec = async () => ({
      exitCode: 0,
      stderr: "",
      stdout: `<?xml version="1.0" encoding="UTF-8"?>
        <log>
          <logentry revision="7">
            <author>bob</author>
            <date>2026-09-10T12:00:00.000000Z</date>
            <msg></msg>
          </logentry>
        </log>`
    });
    const emptyMsgEntry = await repository.blameLog(file, "7");
    assert.strictEqual(emptyMsgEntry?.revision, "7");
    assert.strictEqual(emptyMsgEntry?.msg, "");

    repository.exec = async () => ({
      exitCode: 0,
      stderr: "",
      stdout: "<log></log>"
    });
    assert.strictEqual(await repository.blameLog(file, "8"), undefined);
  });

  test("removeAbsolutePath escapes @ once for absolute and relative paths", async () => {
    svn = new Svn(options);
    const workspaceRoot = path.resolve("peg-root");
    const repository = await new Repository(
      svn,
      workspaceRoot,
      workspaceRoot,
      ConstructorPolicy.LateInit
    );

    assert.equal(
      repository.removeAbsolutePath(path.join(workspaceRoot, "file@v2.ts")),
      "file@v2.ts@"
    );
    assert.equal(
      repository.removeAbsolutePath(
        path.join(workspaceRoot, "dir@1", "file.ts")
      ),
      `${path.join("dir@1", "file.ts")}@`
    );
    assert.equal(
      repository.removeAbsolutePath(
        path.join(workspaceRoot, "dir@1", "file@v3.ts")
      ),
      `${path.join("dir@1", "file@v3.ts")}@`
    );
    assert.equal(repository.removeAbsolutePath("file@v2.ts"), "file@v2.ts@");
    assert.equal(
      repository.removeAbsolutePath("dir@1/file.ts"),
      `${path.join("dir@1", "file.ts")}@`
    );
    assert.equal(
      repository.removeAbsolutePath(path.join(workspaceRoot, "plain.ts")),
      "plain.ts"
    );
    assert.equal(repository.removeAbsolutePath(workspaceRoot), ".");
  });

  test("blame escapes @ once for absolute and relative paths", async () => {
    svn = new Svn(options);
    const workspaceRoot = path.resolve("blame-peg-root");
    const repository = await new Repository(
      svn,
      workspaceRoot,
      workspaceRoot,
      ConstructorPolicy.LateInit
    );
    const calls: Array<{ args: string[]; options?: ICpOptions }> = [];
    repository.exec = async (args, execOptions) => {
      calls.push({ args, options: execOptions });
      return {
        exitCode: 0,
        stderr: "",
        stdout:
          '<?xml version="1.0" encoding="UTF-8"?><blame><target path="file@v2.ts"><entry line-number="1"><commit revision="3"><author>alice</author><date>2026-09-10T00:00:00.000000Z</date></commit></entry></target></blame>'
      };
    };

    const absFileAt = path.join(workspaceRoot, "file@v2.ts");
    const absDirAt = path.join(workspaceRoot, "dir@1", "file.ts");
    const absPlain = path.join(workspaceRoot, "plain.ts");

    const lines = await repository.blame(absFileAt);
    await repository.blame(absDirAt);
    await repository.blame("file@v2.ts");
    await repository.blame("dir@1/file.ts");
    await repository.blame(absPlain);

    assert.equal(lines.length, 1);
    assert.equal(lines[0].revision, "3");
    assert.deepEqual(
      calls.map(call => call.args),
      [
        ["blame", "--xml", "-x", "-w --ignore-eol-style", "file@v2.ts@"],
        [
          "blame",
          "--xml",
          "-x",
          "-w --ignore-eol-style",
          `${path.join("dir@1", "file.ts")}@`
        ],
        ["blame", "--xml", "-x", "-w --ignore-eol-style", "file@v2.ts@"],
        [
          "blame",
          "--xml",
          "-x",
          "-w --ignore-eol-style",
          `${path.join("dir@1", "file.ts")}@`
        ],
        ["blame", "--xml", "-x", "-w --ignore-eol-style", "plain.ts"]
      ]
    );
    assert.ok(calls.every(call => call.options?.logReason === "blame"));
  });

  test("getInfo escapes @ for local paths and URLs while preserving cache lookups", async () => {
    svn = new Svn(options);
    const workspaceRoot = path.resolve("wc@root");
    const repository = await new Repository(
      svn,
      workspaceRoot,
      workspaceRoot,
      ConstructorPolicy.LateInit
    );
    const calls: string[][] = [];
    repository.exec = async args => {
      calls.push(args);
      return {
        exitCode: 0,
        stderr: "",
        stdout:
          '<?xml version="1.0" encoding="UTF-8"?><info><entry kind="file" path="file@v2.ts" revision="42"><url>https://example.test/svn/project/trunk/file@v2.ts</url><repository><root>https://example.test/svn/project</root><uuid>test-repository-uuid</uuid></repository></entry></info>'
      };
    };

    const fileAt = path.join(workspaceRoot, "file@v2.ts");
    const dirAt = path.join(workspaceRoot, "dir@1", "file.ts");
    const urlAt = "https://example.test/svn/project/trunk/file@v2.ts";
    const plain = "plain.ts";

    await repository.getInfo(fileAt, undefined, false);
    await repository.getInfo(fileAt, undefined, false);
    await repository.getInfo(dirAt, undefined, true);
    await repository.getInfo(urlAt, undefined, true, true);
    await repository.getInfo(plain, undefined, true);

    assert.deepEqual(calls, [
      ["info", "--xml", `${fixPathSeparator(fileAt)}@`],
      ["info", "--xml", `${fixPathSeparator(dirAt)}@`],
      ["info", "--xml", `${urlAt}@`],
      ["info", "--xml", plain]
    ]);
  });

  test("plainLogByRevisionBuffer renders UTF-8 log with changed paths from XML output", async () => {
    svn = new Svn(options);
    const repository = await new Repository(
      svn,
      "/tmp/wc",
      "/tmp/wc",
      ConstructorPolicy.LateInit
    );
    const calls: string[][] = [];
    repository.exec = async (args: string[]) => {
      calls.push(args);
      return {
        exitCode: 0,
        stderr: "",
        stdout: `<?xml version="1.0" encoding="UTF-8"?>
<log>
  <logentry revision="3085">
    <author>alice.chen@cloud-eng.dev</author>
    <date>2022-10-05T09:30:57.000000Z</date>
    <paths>
      <path action="M" kind="file">/trunk/src/services/authService.ts</path>
    </paths>
    <msg>feat(auth): 支持中文提交日志无乱码</msg>
  </logentry>
</log>`
      };
    };

    const buffer = await repository.plainLogByRevisionBuffer(3085);
    const text = buffer.toString("utf8");
    assert.deepStrictEqual(calls[0], ["log", "--xml", "-v", "-r", "3085"]);
    assert.ok(text.includes("r3085 | alice.chen@cloud-eng.dev |"));
    assert.ok(
      text.includes("Changed paths:\n   M /trunk/src/services/authService.ts")
    );
    assert.ok(text.includes("feat(auth): 支持中文提交日志无乱码"));
    assert.strictEqual(text.includes("\uFFFD"), false);
  });
});
