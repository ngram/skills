// plan-dispatch/scripts/worker_report.mjs（ワーカーの報告の検査）の動作確認。node --test tests/*.test.mjs で実行する。
// 実際と同じく、チームのディレクトリにコピーしたスクリプトを、子プロセスで動かす。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..", "plan-dispatch", "scripts");
const TEAM_ID = "202612210001";

const markdown = ({ edit = ["`src/`"], summary = ["直した。"], changed = ["`src/a.mjs`"] } = {}) =>
  ["# T01：題名", "", "## 編集してよいファイル", "", ...edit.map((e) => `- ${e}`), "", "## 結果", "", "### 要約", "", ...summary.map((s) => `- ${s}`), "", "### 変えたファイル", "", ...changed.map((c) => `- ${c}`), ""].join("\n");

function setup(md = markdown(), task = {}) {
  const root = mkdtempSync(join(tmpdir(), "plan-dispatch-worker-report-"));
  const dir = join(root, "plan", ".dispatch", TEAM_ID);
  mkdirSync(join(dir, "tasks"), { recursive: true });
  for (const name of ["worker_report.mjs", "team_file.mjs"]) copyFileSync(join(SCRIPTS, name), join(dir, name));
  writeFileSync(
    join(dir, "team.json"),
    JSON.stringify({ version: 1, teamId: TEAM_ID, status: "active", leader: "leader", leaderRef: "l1", workers: [{ id: "WA01", session: "WA01", sessionId: "s1", status: "working", task: "T01" }], tasks: [{ id: "T01", title: "題名", status: "assigned", worker: "WA01", approach: "あ".repeat(30), ...task }] }),
  );
  writeFileSync(join(dir, "tasks", "T01.md"), md);
  return { root, dir };
}
const run = (dir, args, session = "s1") => spawnSync(process.execPath, [join(dir, "worker_report.mjs"), ...args], { encoding: "utf8", env: { ...process.env, CLAUDE_CODE_SESSION_ID: session } });
const clean = (root) => rmSync(root, { recursive: true, force: true });
const snapshot = (dir) => readdirSync(dir, { recursive: true }).filter((n) => /\.(?:json|md)$/u.test(n)).map((n) => [n, readFileSync(join(dir, n), "utf8")]);

test("正しい報告なら、宛先と送るメッセージを出し、何も書かない", () => {
  const { root, dir } = setup();
  const before = snapshot(dir);
  const word = "い".repeat(20);
  const r = run(dir, [join(dir, "tasks", "T01.md"), "done", word]);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trimEnd().split("\n");
  assert.deepEqual(JSON.parse(lines[0]), { to: "leader", ref: "l1", notice: [] });
  assert.deepEqual(lines.slice(1), [`plan-dispatch ${TEAM_ID} done T01`, word]);
  assert.deepEqual(snapshot(dir), before);
  // blocked では、変えたファイルを求めない。
  writeFileSync(join(dir, "tasks", "T01.md"), markdown({ changed: [] }));
  assert.match(run(dir, [join(dir, "tasks", "T01.md"), "blocked", "判断に迷う"]).stdout, /blocked T01\n判断に迷う\n$/u);
  clean(root);
});

test("書き方の誤りを、すべてまとめて示す", () => {
  const { root, dir } = setup(markdown({ summary: ["1", "2", "3", "4"], changed: ["`src/a.mjs`、`src/b.mjs`", "ほかの1つ"] }));
  const r = run(dir, [join(dir, "tasks", "T01.md"), "done", "い".repeat(21)]);
  assert.equal(r.status, 2);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr.trimEnd().split("\n").length, 3, r.stderr);
  for (const re of [/一言（21文字）/u, /要約が4行/u, /読み取れない（ほかの1つ）/u]) assert.match(r.stderr, re);
  for (const [md, word, re] of [
    [markdown({ summary: [] }), "済み", /要約」が空/u],
    [markdown({ changed: ["（ワーカーが、変えたファイルを1行に1つずつ書く）"] }), "済み", /項目が無い/u],
    [markdown(), " ", /一言が空/u],
    [markdown(), "1行目\n2行目", /2行以上/u],
  ]) {
    writeFileSync(join(dir, "tasks", "T01.md"), md);
    const e = run(dir, [join(dir, "tasks", "T01.md"), "done", word]);
    assert.equal(e.status, 2);
    assert.match(e.stderr, re);
  }
  writeFileSync(join(dir, "tasks", "T01.md"), markdown({ changed: ["なし（調査だけ）"] }));
  assert.equal(run(dir, [join(dir, "tasks", "T01.md"), "done", "済み"]).status, 0);
  clean(root);
});

test("担当中でないタスクと、ほかのワーカーのタスクを止める。セッションのIDが無ければ比べない", () => {
  const a = setup(markdown(), { status: "done" });
  const r = run(a.dir, [join(a.dir, "tasks", "T01.md"), "done", "済み"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /担当中のタスクでない（done）/u);
  clean(a.root);
  const b = setup();
  const file = join(b.dir, "tasks", "T01.md");
  assert.match(run(b.dir, [file, "done", "済み"], "other").stderr, /担当はWA01/u);
  assert.equal(run(b.dir, [file, "done", "済み"], "").status, 0);
  clean(b.root);
});

test("編集してよいファイルに無いファイルは、止めずに notice で知らせる。チームのファイルは数えない", () => {
  const { root, dir } = setup(markdown({ changed: ["`src/a.mjs`", "`docs/x.md`", `\`plan/.dispatch/${TEAM_ID}/tasks/T01.md\``] }));
  const r = run(dir, [join(dir, "tasks", "T01.md"), "done", "済み"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout.split("\n")[0]).notice, ["編集してよいファイルに無い可能性がある：docs/x.md"]);
  clean(root);
});

test("引数の誤りと、読めないファイルは終了コード1", () => {
  const { root, dir } = setup();
  const file = join(dir, "tasks", "T01.md");
  assert.equal(run(dir, [file, "done"]).status, 1);
  assert.equal(run(dir, [file, "join", "x"]).status, 1);
  assert.equal(run(dir, [join(dir, "worker.md"), "done", "x"]).status, 1);
  assert.equal(run(dir, [join(dir, "tasks", "T09.md"), "done", "x"]).status, 1);
  writeFileSync(join(dir, "team.json"), "{");
  assert.equal(run(dir, [file, "done", "x"]).status, 1);
  clean(root);
});
