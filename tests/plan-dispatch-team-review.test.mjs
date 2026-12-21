// plan-dispatch/scripts/team_review.mjs（完了の確認の材料）の動作確認。node --test tests/*.test.mjs で実行する。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "plan-dispatch", "scripts", "team_review.mjs");
const TEAM_ID = "202612210002";
const hasGit = spawnSync("git", ["--version"]).status === 0;

const markdown = (edit, changed = [], rest = []) =>
  ["# 題名", "", "## 編集してよいファイル", "", ...edit.map((e) => `- ${e}`), "", "## 結果", "", "### 要約", "", "- 直した", "", "### 変えたファイル", "", ...changed.map((c) => `- ${c}`), "", ...rest, ""].join("\n");

function setup(team, files, { git = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "plan-dispatch-team-review-"));
  const dir = join(root, "plan", ".dispatch", TEAM_ID);
  mkdirSync(join(dir, "tasks"), { recursive: true });
  writeFileSync(join(dir, "team.json"), JSON.stringify({ version: 1, teamId: TEAM_ID, status: "active", workers: [], tasks: [], ...team }));
  for (const [id, md] of Object.entries(files)) writeFileSync(join(dir, "tasks", `${id}.md`), md);
  if (git) spawnSync("git", ["init", "-q"], { cwd: root });
  return root;
}
const put = (root, ...names) => {
  for (const n of names) {
    mkdirSync(dirname(join(root, n)), { recursive: true });
    writeFileSync(join(root, n), "x\n");
  }
};
const run = (root, id = "T01") => {
  const r = spawnSync(process.execPath, [SCRIPT, root, TEAM_ID, id], { encoding: "utf8" });
  return { ...r, json: r.status === 0 ? JSON.parse(r.stdout) : null };
};
const clean = (root) => rmSync(root, { recursive: true, force: true });
const task = (id, extra = {}) => ({ id, title: "題名", status: "pending", worker: "", dependsOn: [], ...extra });

test("結果の要約、残りの行、変えたファイル、範囲の外、答え待ち、割り当てられるようになるタスクをまとめ、何も書かない", { skip: !hasGit }, () => {
  const root = setup(
    {
      tasks: [task("T01", { status: "assigned", worker: "WA01" }), task("T02", { dependsOn: ["T01"] }), task("T03", { dependsOn: ["T01", "T04"] }), task("T04"), task("T05", { dependsOn: ["T01"], closed: true })],
      asks: [{ id: "Q01", task: "T01", text: "どうする", answer: "" }, { id: "Q02", task: "T01", text: "済み", answer: "はい" }, { id: "Q03", task: "T02", text: "別", answer: "" }],
    },
    { T01: markdown(["`src/`、`README.md`", "生成し直すファイル"], ["`src/a.mjs`、`docs/x.md`", "不明"], ["### 範囲の外で残った作業", "", "- 別の不具合", "", "### 空の見出し"]), T05: markdown(["`old.md`"]) },
  );
  const path = join(root, "plan", ".dispatch", TEAM_ID, "team.json");
  const before = readFileSync(path, "utf8");
  const r = run(root);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json, {
    summary: ["直した"],
    rest: ["### 範囲の外で残った作業", "- 別の不具合"],
    changed: ["src/a.mjs", "docs/x.md"],
    outside: ["docs/x.md"],
    unparsed: [{ section: "変えたファイル", line: "不明" }, { section: "編集してよいファイル", line: "生成し直すファイル" }],
    unattributed: [],
    asks: [{ id: "Q01", text: "どうする" }],
    unblocked: ["T02"],
    notice: [],
  });
  assert.equal(readFileSync(path, "utf8"), before);
  clean(root);
});

test("unattributed：作成時からの変更と、担当中か終わったタスクの範囲を除き、未追跡のディレクトリは中のファイルで比べる", { skip: !hasGit }, () => {
  const root = setup(
    {
      baselineStatus: ["?? before/", '?? "\\346\\227\\245\\346\\234\\254.md"', '?? "sp ace.md"', "R  old.md -> new.md"],
      tasks: [task("T01", { status: "done", worker: "WA01" }), task("T02", { status: "assigned", worker: "WA02" }), task("T03")],
    },
    { T01: markdown(["`src/a.mjs`"], ["`src/a.mjs`"]), T02: markdown(["`lib/`"]), T03: markdown(["`later/x.md`"]) },
  );
  put(root, "src/a.mjs", "src/b.mjs", "lib/c.mjs", "before/x/y.md", "日本.md", "英 語.md", "sp ace.md", "new.md", "later/x.md");
  const r = run(root);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([...r.json.unattributed].sort(), ["later/x.md", "src/b.mjs", "英 語.md"].sort());
  assert.deepEqual(r.json.outside, []);
  clean(root);
});

test("名前の変更は、前と後の両方のパスを比べる", { skip: !hasGit }, () => {
  const root = setup({ tasks: [task("T01", { status: "done" })] }, { T01: markdown(["`new.md`"], ["`new.md`"]) });
  put(root, "old.md");
  const git = (...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { cwd: root });
  git("add", "old.md");
  git("commit", "-q", "-m", "x");
  git("mv", "old.md", "new.md");
  assert.deepEqual(run(root).json.unattributed, ["old.md"]);
  clean(root);
});

test("gitのリポジトリでなければ unattributed を確かめず、結果の節の見出しが無い古いファイルも読む", () => {
  const root = setup({ tasks: [task("T01", { status: "done" }), task("T02", { status: "done" })] }, { T01: "# 題名\n\n## 編集してよいファイル\n\n- `src/a.mjs`\n\n## 結果\n\n見出しの無い結果\n" }, { git: false });
  put(root, "src/b.mjs");
  const r = run(root);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([r.json.summary, r.json.rest, r.json.unattributed], [[], ["見出しの無い結果"], []]);
  assert.match(r.json.notice.join("\n"), /gitのリポジトリでない/u);
  assert.match(r.json.notice.join("\n"), /T02のタスクのファイルを読めない/u);
  clean(root);
});

test("引数の誤りと、読めないファイルと、team.json に無いタスクは終了コード1", () => {
  const root = setup({ tasks: [task("T01")] }, { T02: markdown(["`a.md`"]) }, { git: false });
  assert.equal(run(root, "").status, 1);
  assert.equal(run(root, "T01").status, 1);
  assert.equal(run(root, "T02").status, 1);
  clean(root);
});
