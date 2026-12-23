// plan-dispatch/scripts/team_update.mjs の動作確認。node --test tests/*.test.mjs で実行する。
// 一時的なディレクトリに、ルート（plan/.dispatch/<チームID>/team.json と tasks/）を作り、スクリプトを子プロセスで動かす。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "plan-dispatch", "scripts", "team_update.mjs");
const TEAM_ID = "202612070001";

const taskMd = (id, { edit = ["`src/a.mjs`"], changed } = {}) =>
  [
    `# ${id}：題名`,
    "",
    "## 目的",
    "",
    "## 編集してよいファイル",
    "",
    ...edit.map((e) => `- ${e}`),
    "",
    "## 結果",
    "",
    ...(changed === undefined ? ["（ワーカーが、完了か進められないときに書く）"] : ["### 要約", "", "直した。", "", "### 変えたファイル", "", ...changed.map((c) => `- ${c}`)]),
    "",
  ].join("\n");

const task = (id, extra = {}) => ({ id, title: "題名", status: "pending", worker: "", dependsOn: [], problem: "問題", approach: "スクリプトにする", delivery: "planned", goal: "merged", prs: [], closed: false, ...extra });
const worker = (id, extra = {}) => ({ id, session: id, ref: "abc", sessionId: "s", status: "idle", task: "", ...extra });

function setup(team = {}, files = {}) {
  const root = mkdtempSync(join(tmpdir(), "plan-dispatch-team-update-"));
  const dir = join(root, "plan", ".dispatch", TEAM_ID);
  mkdirSync(join(dir, "tasks"), { recursive: true });
  writeFileSync(join(dir, "team.json"), JSON.stringify({ version: 1, teamId: TEAM_ID, status: "active", workers: [], tasks: [], ...team }));
  for (const [id, md] of Object.entries(files)) writeFileSync(join(dir, "tasks", `${id}.md`), md);
  return root;
}

// 手元の Claude Code のセッションの記録と会話の記録を読まないように、設定のディレクトリを無いディレクトリにする。
const NO_CONFIG = join(tmpdir(), "plan-dispatch-no-config");
const run = (root, ...args) => {
  const r = spawnSync(process.execPath, [SCRIPT, root, ...args], { encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: NO_CONFIG } });
  const lines = r.stdout.split("\n").filter(Boolean);
  return { ...r, json: r.status === 0 ? JSON.parse(lines[0]) : null, message: lines.slice(1) };
};
const up = (root, ...args) => run(root, TEAM_ID, ...args);
const team = (root, id = TEAM_ID) => JSON.parse(readFileSync(join(root, "plan", ".dispatch", id, "team.json"), "utf8"));
const todo = (root) => JSON.parse(readFileSync(join(root, "plan", ".dispatch", "todo.json"), "utf8"));
const T = (root, id) => team(root).tasks.find((t) => t.id === id);
const W = (root, id) => team(root).workers.find((w) => w.id === id);
const clean = (root) => rmSync(root, { recursive: true, force: true });

test("assign：タスクとワーカーを書き、sentAt をミリ秒まで記録し、送るメッセージを出す", () => {
  const root = setup({ workers: [worker("WA01")], tasks: [task("T01")] });
  const r = up(root, "assign", "T01", "WA01");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.json.sentAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u);
  assert.deepEqual(r.message, [`plan-dispatch ${TEAM_ID} assign T01`, join(root, "plan", ".dispatch", TEAM_ID, "tasks", "T01.md").replace(/\\/gu, "/")]);
  assert.equal(T(root, "T01").status, "assigned");
  assert.equal(T(root, "T01").worker, "WA01");
  assert.deepEqual(W(root, "WA01"), { ...worker("WA01"), status: "working", task: "T01", lastRequest: { kind: "assign", task: "T01", answered: false, sentAt: r.json.sentAt } });
  assert.ok(team(root).updatedAt);
  clean(root);
});

test("assign：割り当ての前の確認に当たれば、終了コード2で何も書かない", () => {
  const unanswered = worker("WA01", { lastRequest: { kind: "assign", task: "T09", answered: false } });
  const cases = [
    [{ workers: [unanswered], tasks: [task("T01")] }, /前の依頼/u],
    [{ workers: [worker("WA01")], tasks: [task("T01"), task("T02", { status: "blocked", worker: "WA01" })] }, /ほかの担当中のタスク/u],
    [{ workers: [worker("WA01")], tasks: [task("T01", { status: "assigned", worker: "WA02" })] }, /pending でない/u],
    [{ workers: [worker("WA01")], tasks: [task("T01", { dependsOn: ["T00"] }), task("T00")] }, /終わっていない/u],
    [{ workers: [worker("WA01", { status: "gone" })], tasks: [task("T01")] }, /割り当てられない/u],
  ];
  for (const [t, re] of cases) {
    const root = setup(t);
    const before = readFileSync(join(root, "plan", ".dispatch", TEAM_ID, "team.json"), "utf8");
    const r = up(root, "assign", "T01", "WA01");
    assert.equal(r.status, 2, r.stdout);
    assert.match(r.stderr, re);
    assert.equal(readFileSync(join(root, "plan", ".dispatch", TEAM_ID, "team.json"), "utf8"), before);
    clean(root);
  }
});

test("done：一言を書き、ワーカーを空け、delivery は変えず、報告のファイルを reports/done/ に移す", () => {
  const root = setup({
    workers: [worker("WA01", { status: "working", task: "T01", lastRequest: { kind: "assign", task: "T01", answered: false, sentAt: "2026-12-07T00:00:00.000Z" } })],
    tasks: [task("T01", { status: "assigned", worker: "WA01" })],
  });
  const reports = join(root, "plan", ".dispatch", TEAM_ID, "reports");
  mkdirSync(reports);
  writeFileSync(join(reports, "20261207T010000000Z-T01-done.json"), "{}");
  writeFileSync(join(reports, "20261207T020000000Z-T01-done.json"), "{}");
  const r = up(root, "done", "T01", "直した");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.report, "20261207T010000000Z-T01-done.json");
  assert.deepEqual(readdirSync(join(reports, "done")), ["20261207T010000000Z-T01-done.json"]);
  assert.ok(existsSync(join(reports, "20261207T020000000Z-T01-done.json")), "新しい方（重複）は残す");
  assert.equal(T(root, "T01").status, "done");
  assert.equal(T(root, "T01").note, "直した");
  assert.equal(T(root, "T01").delivery, "planned");
  assert.equal(W(root, "WA01").status, "idle");
  assert.equal(W(root, "WA01").task, "");
  assert.equal(W(root, "WA01").lastRequest.answered, true);
  clean(root);
});

test("done と blocked：20文字を超えるか2行以上の一言と、担当中でないタスクは、終了コード2", () => {
  const root = setup({ workers: [worker("WA01", { status: "working", task: "T01" })], tasks: [task("T01", { status: "assigned", worker: "WA01", approach: "あ".repeat(30) }), task("T02")] });
  const long = up(root, "done", "T01", "い".repeat(21));
  assert.equal(long.status, 2);
  assert.match(long.stderr, /20文字以内に縮めて/u);
  assert.equal(up(root, "done", "T01", "1行目\n2行目").status, 2);
  // 対応方針が上限の30文字でも、20文字の一言をそのまま記録する。
  assert.equal(up(root, "blocked", "T01", "い".repeat(20)).status, 0);
  assert.equal(T(root, "T01").note, "い".repeat(20));
  assert.equal(T(root, "T01").status, "blocked");
  assert.equal(W(root, "WA01").status, "working", "blocked では、ワーカーは作業中のまま");
  const r = up(root, "done", "T02", "済み");
  assert.equal(r.status, 2);
  assert.match(r.stderr, /担当中でない/u);
  clean(root);
});

test("answer：blocked のタスクを assigned に戻し、lastRequest を answer にし、送るメッセージを出す", () => {
  const root = setup({ workers: [worker("WA01", { status: "working", task: "T01", lastRequest: { kind: "assign", task: "T01", answered: true } })], tasks: [task("T01", { status: "blocked", worker: "WA01" })] });
  const r = up(root, "answer", "T01", "Aにする");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.message, [`plan-dispatch ${TEAM_ID} answer T01`, "Aにする"]);
  assert.equal(T(root, "T01").status, "assigned");
  assert.deepEqual(W(root, "WA01").lastRequest, { kind: "answer", task: "T01", answered: false, sentAt: r.json.sentAt });
  assert.equal(up(root, "answer", "T01").status, 2, "blocked でなくなったタスクには答えない");
  clean(root);
});

test("invite と join：招待を書き、参加で idle にする。担当中のタスクがあるワーカーは working のまま", () => {
  const root = setup({ tasks: [task("T01", { status: "assigned", worker: "WA02" })], workers: [worker("WA02", { status: "working", task: "T01" })] });
  assert.equal(up(root, "invite", "WA01", "tab1", "--ref", "r1").status, 0);
  assert.deepEqual(W(root, "WA01").lastRequest, { kind: "invite", task: "", answered: false });
  assert.equal(up(root, "invite", "WA01", "tab1").status, 2, "いるワーカーは招待し直さない");
  const j = up(root, "join", "WA01", "tab1", "sid-1");
  assert.equal(j.status, 0, j.stderr);
  assert.equal(W(root, "WA01").status, "idle");
  assert.equal(W(root, "WA01").sessionId, "sid-1");
  assert.equal(W(root, "WA01").lastRequest.answered, true);
  assert.equal(up(root, "join", "WA02", "tab2", "sid-2").json.status, "working");
  clean(root);
});

test("add：題名の長さを確かめ、goal を編集してよいファイルとgitの管理外かどうかから決める", (t) => {
  if (spawnSync("git", ["--version"]).status !== 0) return t.skip("git が無い");
  const root = setup({}, {
    T01: taskMd("T01", { edit: ["`src/a.mjs`"] }),
    T02: taskMd("T02", { edit: ["`plan/20261207_x.md`（gitの管理外）"] }),
    T03: taskMd("T03", { edit: ["`plan/.dispatch/notes/x.json`"] }),
  });
  spawnSync("git", ["init", "-q"], { cwd: root });
  writeFileSync(join(root, ".gitignore"), "plan/\n");
  const add = (id, ...extra) => up(root, "add", id, "--title", "題名", "--problem", "問題", "--approach", "方針", ...extra);
  assert.equal(add("T01").json.goal, "merged");
  assert.equal(add("T02").json.goal, "planned");
  assert.equal(add("T03").json.goal, "implemented");
  assert.equal(add("T04", "--goal", "implemented", "--depends", "T01,T02").json.goal, "implemented");
  assert.deepEqual(T(root, "T04"), task("T04", { approach: "方針", goal: "implemented", dependsOn: ["T01", "T02"] }));
  // 1行に複数のファイルがあるとき、2つ目以降も見て決める。
  writeFileSync(join(root, "plan", ".dispatch", TEAM_ID, "tasks", "T07.md"), taskMd("T07", { edit: ["`plan/20261207_x.md`、`src/a.mjs`"] }));
  assert.equal(add("T07").json.goal, "merged");
  assert.equal(add("T01").status, 2, "同じIDは足さない");
  assert.equal(up(root, "add", "T05", "--title", "あ".repeat(19), "--problem", "p", "--approach", "a", "--goal", "merged").status, 2);
  assert.equal(add("T06").status, 2, "タスクのファイルが無く、--goal も無ければ決められない");
  clean(root);
});

test("check：変えたファイルから goal を見直し、delivery を implemented にする", (t) => {
  if (spawnSync("git", ["--version"]).status !== 0) return t.skip("git が無い");
  const root = setup(
    { tasks: [task("T01", { status: "done" }), task("T02", { status: "done", goal: "implemented" }), task("T03", { status: "done", goal: "planned" })] },
    {
      T01: taskMd("T01", { changed: ["plan/20261207_x.md（gitの管理外）"] }),
      T02: taskMd("T02", { changed: ["`src/a.mjs`"] }),
      T03: taskMd("T03", { changed: ["plan/20261207_y.md"] }),
    },
  );
  spawnSync("git", ["init", "-q"], { cwd: root });
  writeFileSync(join(root, ".gitignore"), "plan/\n");
  const a = up(root, "check", "T01");
  assert.equal(a.json.goal, "implemented");
  assert.match(a.json.notice, /mergedからimplemented/u);
  assert.equal(T(root, "T01").delivery, "implemented");
  assert.equal(up(root, "check", "T02").json.goal, "merged");
  const c = up(root, "check", "T03");
  assert.equal(c.json.goal, "planned");
  // 1行に複数のファイルがあるとき、2つ目以降も見る。読み取れない行は notice に出す。
  writeFileSync(join(root, "plan", ".dispatch", TEAM_ID, "tasks", "T03.md"), taskMd("T03", { changed: ["`plan/20261207_y.md`、`src/a.mjs`", "ほかの1つ"] }));
  const many = up(root, "check", "T03");
  assert.equal(many.json.goal, "merged");
  assert.match(many.json.notice, /読み取れない行がある（ほかの1つ）/u);
  const back = team(root);
  Object.assign(back.tasks[2], { goal: "planned", delivery: "planned" });
  writeFileSync(join(root, "plan", ".dispatch", TEAM_ID, "team.json"), JSON.stringify(back));
  assert.equal(T(root, "T03").delivery, "planned", "Planを書くタスクは planned のまま");
  assert.equal(up(root, "check", "T01", "--goal", "merged").json.goal, "merged");
  clean(root);
});

test("commit、pr、merged：実装状況を進め、merged で doneAt を書く", () => {
  const root = setup({ tasks: [task("T01", { status: "done", delivery: "implemented" }), task("T02", { status: "done", delivery: "implemented" }), task("T03")] });
  assert.equal(up(root, "commit", "T01", "T02").status, 0);
  assert.equal(up(root, "commit", "T03").status, 2, "done でないタスクはコミット済みにしない");
  assert.equal(up(root, "pr", "51", "T01", "T02").status, 0);
  assert.equal(up(root, "pr", "51", "T01").status, 0, "同じ番号は重ねない");
  assert.deepEqual(T(root, "T01").prs, [51]);
  const m = up(root, "merged", "--pr", "51");
  assert.deepEqual(m.json.tasks, ["T01", "T02"]);
  assert.equal(T(root, "T02").delivery, "merged");
  assert.equal(T(root, "T02").doneAt, m.json.doneAt);
  clean(root);
});

test("unmerged：閉じたPRを prs から closedPrs に移し、prs が空なら implemented に戻す。--close でDoneに移す", () => {
  const root = setup({
    workers: [worker("WA01")],
    tasks: [
      task("T01", { status: "done", delivery: "committed", prs: [61] }),
      task("T02", { status: "done", delivery: "committed", prs: [61, 62], worker: "WA01" }),
      task("T03", { status: "done", delivery: "committed", prs: [63] }),
      task("T04", { status: "done", delivery: "committed", prs: [64] }),
    ],
    asks: [{ id: "Q01", task: "T04", text: "どうする", askedAt: "2026-12-01T00:00:00.000Z", answer: "", answeredAt: "" }],
  });
  const a = up(root, "unmerged", "61");
  assert.equal(a.status, 0, a.stderr);
  assert.deepEqual(a.json, { op: "unmerged", pr: 61, tasks: ["T01", "T02"], implemented: ["T01"], closed: [] });
  assert.deepEqual(T(root, "T01").prs, []);
  assert.deepEqual(T(root, "T01").closedPrs, [61]);
  assert.equal(T(root, "T01").delivery, "implemented");
  assert.equal(T(root, "T01").closed, false, "--close が無ければ閉じない（作り直す）");
  // ほかのPRが残っているタスクは、committed のまま。
  assert.deepEqual(T(root, "T02").prs, [62]);
  assert.equal(T(root, "T02").delivery, "committed");
  // --close：closed と doneAt と note を書く。
  const c = up(root, "unmerged", "63", "--close");
  assert.equal(c.status, 0, c.stderr);
  assert.deepEqual(c.json.closed, ["T03"]);
  const t3 = T(root, "T03");
  assert.equal(t3.closed, true);
  assert.equal(t3.note, "PR #63を閉じた（未マージ）");
  assert.ok(Date.parse(t3.doneAt) > 0);
  assert.deepEqual(t3.closedPrs, [63]);
  // その番号を持つタスクが無ければ、終了コード2。
  const before = readFileSync(join(root, "plan", ".dispatch", TEAM_ID, "team.json"), "utf8");
  const none = up(root, "unmerged", "61");
  assert.equal(none.status, 2);
  assert.match(none.stderr, /PR #61 を prs に持つタスクが無い/u);
  // 答えを待っている事項のあるタスクは、--close で閉じない。
  const asked = up(root, "unmerged", "64", "--close");
  assert.equal(asked.status, 2);
  assert.match(asked.stderr, /close <タスクID> --asks/u);
  assert.equal(readFileSync(join(root, "plan", ".dispatch", TEAM_ID, "team.json"), "utf8"), before, "止めたときは何も書かない");
  assert.equal(up(root, "unmerged", "x").status, 1);
  clean(root);
});

test("add --chain と chain：一連のタスクを最初のタスクのIDで結び付け、別の一連のタスクのものは終了コード2", () => {
  const root = setup({ tasks: [task("T01", { goal: "planned" }), task("T02"), task("T05"), task("T06", { chain: "T05" })] });
  const a = up(root, "add", "T03", "--title", "実装", "--problem", "p", "--approach", "a", "--goal", "merged", "--chain", "T01");
  assert.equal(a.status, 0, a.stderr);
  assert.equal(a.json.chain, "T01");
  assert.equal(T(root, "T03").chain, "T01");
  assert.equal(T(root, "T01").chain, "T01", "最初のタスクにも自分のIDを書く");
  // 続くタスクを元にしても、最初のタスクのIDになる。
  assert.equal(up(root, "add", "T04", "--title", "修正", "--problem", "p", "--approach", "a", "--goal", "planned", "--chain", "T03").json.chain, "T01");
  assert.equal(up(root, "add", "T09", "--title", "x", "--problem", "p", "--approach", "a", "--goal", "merged", "--chain", "T99").status, 2);
  const c = up(root, "chain", "T01", "T02");
  assert.equal(c.status, 0, c.stderr);
  assert.deepEqual(c.json, { op: "chain", chain: "T01", tasks: ["T01", "T02", "T03", "T04"], depends: [], closed: [], waiting: [] });
  const other = up(root, "chain", "T01", "T06");
  assert.equal(other.status, 2);
  assert.match(other.stderr, /別の一連のタスク（T05）/u);
  assert.equal(T(root, "T06").chain, "T05");
  clean(root);
});

test("merged と chain：一連のタスクのマージで、作業を終えたPlanのタスクを閉じる。終わっていないタスクがあれば閉じない", () => {
  const root = setup({
    tasks: [
      task("T01", { status: "done", goal: "planned", chain: "T01" }),
      task("T02", { status: "done", goal: "planned", delivery: "planned", chain: "T01" }),
      task("T03", { status: "done", delivery: "committed", prs: [61], chain: "T01" }),
      task("T04", { status: "assigned", goal: "planned", worker: "WA01", chain: "T01" }),
      task("T05", { status: "done", goal: "planned" }),
    ],
  });
  const m = up(root, "merged", "--pr", "61");
  assert.equal(m.status, 0, m.stderr);
  assert.deepEqual(m.json.chains, [{ chain: "T01", closed: [], waiting: ["T04"] }]);
  assert.equal(T(root, "T01").closed, false, "T04 が終わるまで閉じない");
  // T04 が終わったら、突き合わせのスクリプトの chain-unclosed を見て、chain で閉じる。
  const t = team(root);
  t.tasks.find((x) => x.id === "T04").status = "done";
  writeFileSync(join(root, "plan", ".dispatch", TEAM_ID, "team.json"), JSON.stringify(t));
  const c = up(root, "chain", "T01");
  assert.equal(c.status, 0, c.stderr);
  assert.deepEqual(c.json.closed, ["T01", "T02", "T04"]);
  for (const id of ["T01", "T02", "T04"]) {
    assert.equal(T(root, id).closed, true);
    assert.ok(Date.parse(T(root, id).doneAt) > 0);
  }
  assert.equal(T(root, "T03").closed, false, "マージ済みのタスクには closed を付けない");
  assert.equal(T(root, "T05").closed, false, "一連のタスクでないタスクは閉じない");
  clean(root);
});

test("merged：一連のタスクで終わっていないタスクが無ければ、マージと同時に閉じる。chain の無いタスクは chains を出さない", () => {
  const root = setup({
    tasks: [
      task("T01", { status: "done", goal: "planned", chain: "T01" }),
      task("T02", { status: "done", delivery: "committed", chain: "T01" }),
      task("T03", { status: "done", delivery: "committed" }),
    ],
  });
  const m = up(root, "merged", "T02");
  assert.deepEqual(m.json.chains, [{ chain: "T01", closed: ["T01"], waiting: [] }]);
  assert.equal(T(root, "T01").closed, true);
  assert.equal(T(root, "T01").doneAt, m.json.doneAt);
  assert.equal(up(root, "merged", "T03").json.chains, undefined);
  clean(root);
});

test("ask と resolve：事項に番号を振り、--plan で Plan の「未確定事項・要確認」を1件ずつ取り込む", () => {
  const root = setup({ tasks: [task("T01")] });
  writeFileSync(
    join(root, "plan", "p.md"),
    "# P\n\n## 未確定事項・要確認\n\n### 利用者に\n\n1. Aにするか\n   - 選択肢\n2. Bにするか\n- Cの扱い\n\n## 次\n\n- 外\n",
  );
  assert.deepEqual(up(root, "ask", "T01", "どちらにするか").json.asks, ["Q01"]);
  const p = up(root, "ask", "T01", "--plan", "plan/p.md");
  assert.deepEqual(p.json.asks, ["Q02", "Q03", "Q04"]);
  assert.deepEqual(team(root).asks.map((a) => a.text), ["どちらにするか", "Aにするか", "Bにするか", "Cの扱い"]);
  assert.equal(up(root, "ask", "-", "全体のこと").json.task, null);
  assert.equal(up(root, "resolve", "Q01", "Aにする").status, 0);
  assert.equal(team(root).asks[0].answer, "Aにする");
  assert.ok(team(root).asks[0].answeredAt);
  clean(root);
});

test("close：答えを待っている事項があれば、--asks が無いと止め、keep と drop で扱う", () => {
  const root = setup({ workers: [worker("WA01", { status: "working", task: "T01", lastRequest: { kind: "assign", task: "T01", answered: false } })], tasks: [task("T01", { status: "assigned", worker: "WA01" }), task("T02", { status: "done" })] });
  up(root, "ask", "T01", "Aか");
  up(root, "ask", "T02", "Bか");
  const r = up(root, "close", "T01");
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Q01/u);
  assert.equal(up(root, "close", "T01", "--asks", "keep").status, 0);
  assert.deepEqual(team(root).asks[0], { ...team(root).asks[0], task: "", text: "T01：Aか" });
  assert.equal(T(root, "T01").closed, true);
  assert.ok(T(root, "T01").doneAt);
  assert.equal(W(root, "WA01").status, "idle", "担当のワーカーを空ける");
  assert.equal(W(root, "WA01").lastRequest.answered, true);
  assert.equal(up(root, "close", "T02", "--asks", "drop").status, 0);
  assert.equal(team(root).asks[1].answer, "不要（T02を閉じた）");
  clean(root);
});

test("hold と close --hold：保留を from 付きの ToDo にし、todo remove --resume で元に戻す", () => {
  const root = setup({ tasks: [task("T01", { status: "done", title: "とても長い題名のタスクの名前ですよね本当に" }), task("T02")] });
  writeFileSync(join(root, "plan", ".dispatch", "todo.json"), JSON.stringify({ version: 1, todos: [{ id: "TD07", title: "前から", summary: "s", plan: "", related: [], createdAt: "x" }], updatedAt: "" }));
  up(root, "ask", "T02", "設定を変えるか");
  const h = up(root, "hold", "Q01", "--summary", "今は直さない");
  assert.equal(h.status, 0, h.stderr);
  assert.equal(h.json.todo, "TD08");
  assert.equal(team(root).asks[0].heldAs, "TD08");
  assert.deepEqual(todo(root).todos[1], { ...todo(root).todos[1], id: "TD08", title: "設定を変えるか", summary: "今は直さない", related: ["T02"], from: "Q01", fromTeam: TEAM_ID });
  assert.equal(up(root, "hold", "Q01", "--summary", "x").status, 2, "保留済みの事項は保留にしない");

  const c = up(root, "close", "T01", "--hold", "優先度が低い");
  assert.equal(c.status, 0, c.stderr);
  assert.equal(T(root, "T01").note, "保留：優先度が低い");
  up(root, "close", "T02", "--hold", "長".repeat(40));
  assert.equal([...T(root, "T02").note].length, 34);
  assert.equal(run(root, "-", "todo", "remove", todo(root).todos.find((t) => t.from === "T02").id, "--resume").status, 0);
  const held = todo(root).todos.find((t) => t.from === "T01");
  assert.equal(held.id, "TD09");
  assert.equal([...held.title].length, 18);
  assert.equal(held.summary, "優先度が低い");
  // 元のタスクの問題と対応方針を写す。事項の保留は、指定しなければ書かない。
  assert.equal(held.problem, "問題");
  assert.equal(held.approach, "スクリプトにする");
  assert.equal("problem" in todo(root).todos[1], false);

  // 外した番号は使い直さない。
  assert.equal(run(root, "-", "todo", "remove", "TD09", "--resume").status, 0);
  assert.equal(T(root, "T01").closed, false);
  assert.equal(T(root, "T01").status, "pending");
  assert.equal(T(root, "T01").note, undefined);
  assert.equal(run(root, "-", "todo", "add", "--title", "新しい", "--summary", "s").json.todo, "TD11");
  assert.equal(run(root, "-", "todo", "remove", "TD08", "--resume").status, 0);
  assert.equal(team(root).asks[0].heldAs, undefined);
  assert.deepEqual(todo(root).todos.map((t) => t.id), ["TD07", "TD11"]);
  assert.equal(run(root, "-", "todo", "remove", "TD07", "--resume").status, 2, "from の無い ToDo は戻せない");
  clean(root);
});

test("todo remove --resume：元のチームが閉じていれば止め、ToDo を残す", () => {
  const root = setup({ status: "done", tasks: [task("T01", { status: "done" })] });
  assert.equal(up(root, "close", "T01", "--hold", "あとで").status, 0);
  const r = run(root, "-", "todo", "remove", "TD01", "--resume");
  assert.equal(r.status, 2);
  assert.match(r.stderr, /進行中でない/u);
  assert.equal(todo(root).todos.length, 1);
  assert.equal(run(root, "-", "todo", "remove", "TD01").status, 0);
  assert.equal(todo(root).todos.length, 0);
  clean(root);
});

test("todo add：チームIDに - を受け付け、todo.json が無ければ作る。チームの操作には - を受け付けない", () => {
  const root = mkdtempSync(join(tmpdir(), "plan-dispatch-team-update-"));
  const r = run(root, "-", "todo", "add", "--title", "後で", "--summary", "環境が無い", "--related", "T03、TD02", "--plan", "plan/x.md");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(todo(root).todos[0], { id: "TD01", title: "後で", summary: "環境が無い", plan: "plan/x.md", related: ["T03", "TD02"], createdAt: todo(root).todos[0].createdAt });
  assert.equal(run(root, "-", "todo", "add", "--title", "x", "--summary", "s", "--from", "Q01").status, 1, "--from と --from-team は組");
  assert.equal(run(root, "-", "assign", "T01", "WA01").status, 1);
  clean(root);
});

test("todo add と hold：--problem と --approach を書き、長すぎるか2行以上なら終了コード2で何も書かない", () => {
  const root = setup({ tasks: [task("T01")] });
  const problem = "あ".repeat(38);
  const approach = "い".repeat(30);
  const r = run(root, "-", "todo", "add", "--title", "後で", "--summary", "環境が無い", "--problem", problem, "--approach", approach);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(todo(root).todos[0], { id: "TD01", title: "後で", summary: "環境が無い", problem, approach, plan: "", related: [], createdAt: todo(root).todos[0].createdAt });
  const before = readFileSync(join(root, "plan", ".dispatch", "todo.json"), "utf8");
  for (const [args, re] of [
    [["--problem", `${problem}う`], /問題（--problem）（39文字）が長い。38文字以内/u],
    [["--approach", `${approach}う`], /対応方針（--approach）（31文字）が長い。30文字以内/u],
    [["--problem", "1行目\n2行目"], /1行で書く/u],
  ]) {
    const bad = run(root, "-", "todo", "add", "--title", "x", "--summary", "s", ...args);
    assert.equal(bad.status, 2, args.join(" "));
    assert.match(bad.stderr, re);
  }
  assert.equal(readFileSync(join(root, "plan", ".dispatch", "todo.json"), "utf8"), before);
  // 事項の保留も、指定すれば問題と対応方針を書く。
  up(root, "ask", "T01", "設定を変えるか");
  assert.equal(up(root, "hold", "Q01", "--summary", "今は直さない", "--approach", `${approach}う`).status, 2);
  assert.equal(up(root, "hold", "Q01", "--summary", "今は直さない", "--problem", "設定が古い", "--approach", "設定を直す").status, 0);
  assert.deepEqual([todo(root).todos[1].problem, todo(root).todos[1].approach], ["設定が古い", "設定を直す"]);
  // タスクの add も、同じ上限で確かめる。
  assert.equal(up(root, "add", "T02", "--title", "x", "--problem", `${problem}う`, "--approach", "a", "--goal", "merged").status, 2);
  clean(root);
});

test("gone と discard：ワーカーがいなくなったら担当中のタスクを pending に戻し、報告のファイルを外せる", () => {
  const root = setup({ workers: [worker("WA01", { status: "working", task: "T01" })], tasks: [task("T01", { status: "assigned", worker: "WA01" })] });
  assert.deepEqual(up(root, "gone", "WA01").json.pending, ["T01"]);
  assert.equal(T(root, "T01").status, "pending");
  assert.equal(W(root, "WA01").status, "gone");
  const reports = join(root, "plan", ".dispatch", TEAM_ID, "reports");
  mkdirSync(reports);
  writeFileSync(join(reports, "20261207T010000000Z-T01-done.json"), "{}");
  assert.equal(up(root, "discard", "20261207T010000000Z-T01-done.json").status, 0);
  assert.ok(existsSync(join(reports, "done", "20261207T010000000Z-T01-done.json")));
  assert.equal(up(root, "discard", "../team.json").status, 1);
  clean(root);
});

test("decline：ワーカーを外し、報告のファイルを移す。担当中のタスクがあれば終了コード2", () => {
  const root = setup({ workers: [worker("WA01", { status: "invited" }), worker("WA02", { status: "working", task: "T01" })], tasks: [task("T01", { status: "assigned", worker: "WA02" })] });
  const reports = join(root, "plan", ".dispatch", TEAM_ID, "reports");
  mkdirSync(reports);
  writeFileSync(join(reports, "20261207T010000000Z-WA01-decline.json"), "{}");
  const r = up(root, "decline", "WA01");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.report, "20261207T010000000Z-WA01-decline.json");
  assert.deepEqual(team(root).workers.map((w) => w.id), ["WA02"]);
  const busy = up(root, "decline", "WA02");
  assert.equal(busy.status, 2);
  assert.match(busy.stderr, /gone/u);
  assert.equal(up(root, "decline", "WA09").status, 2);
  clean(root);
});

test("reinvite と resend：Copilotを招待し直してもタスクは assigned のまま、参加し直したら依頼を送り直す", () => {
  const copilot = worker("WA03", { session: "copilot", ref: "", sessionId: "", status: "working", task: "T01", copilotSession: "old", lastRequest: { kind: "answer", task: "T01", answered: false, sentAt: "2026-12-01T00:00:00.000Z" } });
  const root = setup({ workers: [copilot, worker("WA01")], tasks: [task("T01", { status: "assigned", worker: "WA03" })] });
  assert.equal(up(root, "reinvite", "WA01").status, 2);
  assert.equal(up(root, "reinvite", "WA03").status, 0);
  assert.deepEqual(W(root, "WA03"), { ...copilot, status: "invited", task: "T01", copilotSession: "", lastRequest: { kind: "invite", task: "", answered: false } });
  assert.equal(T(root, "T01").status, "assigned");
  // 参加の前は送り直せない。
  assert.match(up(root, "resend", "WA03").stderr, /まだ参加していない/u);
  // --copilot-session は Copilot だけ。
  assert.equal(up(root, "join", "WA01", "WA01", "s", "--copilot-session", "x").status, 2);
  assert.equal(up(root, "join", "WA03", "copilot", "", "--copilot-session", "new").status, 0);
  assert.equal(W(root, "WA03").copilotSession, "new");
  assert.equal(W(root, "WA03").status, "working");
  // 最後の依頼が invite なので、--kind が要る。
  assert.match(up(root, "resend", "WA03").stderr, /--kind/u);
  const r = up(root, "resend", "WA03", "--kind", "answer", "答えの本文");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.message, [`plan-dispatch ${TEAM_ID} answer T01`, "答えの本文"]);
  assert.deepEqual(W(root, "WA03").lastRequest, { kind: "answer", task: "T01", answered: false, sentAt: r.json.sentAt });
  clean(root);
});

test("resend：Claude Codeのワーカーは最後の assign をそのまま送り直す。担当中でなければ終了コード2", () => {
  const w = worker("WA01", { status: "working", task: "T01", lastRequest: { kind: "assign", task: "T01", answered: false, sentAt: "2026-12-01T00:00:00.000Z" } });
  const root = setup({ workers: [w, worker("WA02")], tasks: [task("T01", { status: "assigned", worker: "WA01" }), task("T02", { status: "blocked", worker: "WA02" })] });
  const r = up(root, "resend", "WA01");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.message[0], `plan-dispatch ${TEAM_ID} assign T01`);
  assert.notEqual(W(root, "WA01").lastRequest.sentAt, "2026-12-01T00:00:00.000Z");
  assert.match(up(root, "resend", "WA02", "--kind", "assign").stderr, /answer を使う/u);
  clean(root);
});

test("rename と leader：名前、参照、セッションのIDを書き換える。使われている名前は終了コード2", () => {
  const root = setup({ leader: "old", leaderRef: "r0", leaderSessionId: "s0", workers: [worker("WA01"), worker("WA02")] });
  assert.equal(up(root, "rename", "WA01", "--session", "new-name", "--ref", "r1").status, 0);
  assert.equal(W(root, "WA01").session, "new-name");
  assert.equal(W(root, "WA01").ref, "r1");
  assert.equal(up(root, "rename", "WA02", "--session", "new-name").status, 2);
  assert.equal(up(root, "rename", "WA01", "--copilot-session", "x").status, 2);
  assert.equal(up(root, "rename", "WA01").status, 1);
  assert.equal(up(root, "leader", "me", "--ref", "r9", "--session-id", "s9").status, 0);
  const t = team(root);
  assert.deepEqual([t.leader, t.leaderRef, t.leaderSessionId], ["me", "r9", "s9"]);
  clean(root);
});

test("unassign と idle：タスクを pending に、ワーカーを idle に戻す。今作業しているタスクと、担当中のあるワーカーは終了コード2", () => {
  const root = setup({
    workers: [worker("WA01", { status: "working", task: "T01", lastRequest: { kind: "assign", task: "T02", answered: false } }), worker("WA02", { status: "working", task: "" })],
    tasks: [task("T01", { status: "assigned", worker: "WA01" }), task("T02", { status: "assigned", worker: "WA01" })],
  });
  assert.match(up(root, "unassign", "T01").stderr, /今作業している/u);
  assert.equal(up(root, "unassign", "T02").status, 0);
  assert.equal(T(root, "T02").status, "pending");
  assert.equal(W(root, "WA01").status, "working");
  assert.equal(W(root, "WA01").lastRequest.answered, true);
  assert.equal(up(root, "unassign", "T01").status, 0);
  assert.deepEqual([W(root, "WA01").status, W(root, "WA01").task], ["idle", ""]);
  assert.equal(up(root, "unassign", "T01").status, 2);
  assert.equal(up(root, "idle", "WA02").status, 0);
  assert.equal(W(root, "WA02").status, "idle");
  assert.equal(up(root, "idle", "WA02").status, 2);
  clean(root);
});

test("gone --keep：Copilotのワーカーだけ、担当中のタスクを戻さずに gone にする", () => {
  const root = setup({ workers: [worker("WA01", { status: "working", task: "T01" }), worker("WA03", { session: "copilot", status: "working", task: "T02" })], tasks: [task("T01", { status: "assigned", worker: "WA01" }), task("T02", { status: "assigned", worker: "WA03" })] });
  assert.equal(up(root, "gone", "WA01", "--keep").status, 2);
  const r = up(root, "gone", "WA03", "--keep");
  assert.deepEqual(r.json.kept, ["T02"]);
  assert.equal(T(root, "T02").status, "assigned");
  assert.deepEqual([W(root, "WA03").status, W(root, "WA03").task], ["gone", "T02"]);
  clean(root);
});

// ---- create ----

// create を、環境変数を決めて動かす（テストを動かすセッションの CLAUDE_CODE_SESSION_ID と PLAN_DISPATCH_MAX_AGENTS を持ち込まない）。
const createArgs = ["create", "--leader", "me", "--ref", "r1", "--sessions", "me,other", "--invoked-as", "plan-dispatch:plan-dispatch"];
function create(root, extra = [], env = {}) {
  const base = { ...process.env };
  delete base.CLAUDE_CODE_SESSION_ID;
  delete base.PLAN_DISPATCH_MAX_AGENTS;
  const r = spawnSync(process.execPath, [SCRIPT, root, "-", ...createArgs, ...extra], { encoding: "utf8", env: { ...base, ...env } });
  return { ...r, json: r.status === 0 ? JSON.parse(r.stdout.split("\n")[0]) : null };
}
const emptyRoot = (plans = []) => {
  const root = mkdtempSync(join(tmpdir(), "plan-dispatch-team-create-"));
  mkdirSync(join(root, "plan"));
  for (const p of plans) writeFileSync(join(root, "plan", p), "# Plan\n");
  return root;
};
const teamAt = (root, id) => JSON.parse(readFileSync(join(root, "plan", ".dispatch", id, "team.json"), "utf8"));
const TEMPLATE_KEYS = Object.keys(JSON.parse(readFileSync(join(dirname(SCRIPT), "..", "assets", "team.json"), "utf8")));

test("create：Planから、雛形のキーの順で team.json を作り、worker.md と tasks/ を置く", () => {
  const root = emptyRoot(["20261219_foo bar.md"]);
  const r = create(root, ["--plan", "plan/20261219_foo bar.md"], { CLAUDE_CODE_SESSION_ID: "sid1" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.teamId, "20261219_foo-bar");
  assert.equal(r.json.dir, join(root, "plan", ".dispatch", "20261219_foo-bar").replace(/\\/gu, "/"));
  const t = teamAt(root, "20261219_foo-bar");
  assert.deepEqual(Object.keys(t), TEMPLATE_KEYS);
  assert.deepEqual(
    { teamLetter: t.teamLetter, status: t.status, plan: t.plan, leader: t.leader, leaderRef: t.leaderRef, leaderSessionId: t.leaderSessionId, invokedAs: t.invokedAs, maxAgents: t.maxAgents, sessionsAtStart: t.sessionsAtStart, workers: t.workers, tasks: t.tasks, asks: t.asks },
    { teamLetter: "A", status: "active", plan: "plan/20261219_foo bar.md", leader: "me", leaderRef: "r1", leaderSessionId: "sid1", invokedAs: "/plan-dispatch:plan-dispatch", maxAgents: 10, sessionsAtStart: ["me", "other"], workers: [], tasks: [], asks: [] },
  );
  assert.ok(existsSync(join(r.json.dir, "worker.md")));
  assert.ok(existsSync(join(r.json.dir, "tasks")));
  // ワーカーの報告の検査のスクリプトを、読み込むモジュールと一緒に置く。
  for (const name of ["worker_report.mjs", "team_file.mjs"]) assert.equal(readFileSync(join(r.json.dir, name), "utf8"), readFileSync(join(dirname(SCRIPT), name), "utf8"));
  // 作ったチームに、ほかの操作がそのまま使える。
  assert.equal(run(root, r.json.teamId, "invite", "WA01", "w1").status, 0);
  clean(root);
});

test("create：Planが無ければ日時のチームIDにし、既にあるIDと copilot には -2 以降を付ける", () => {
  const root = emptyRoot(["copilot.md"]);
  const a = create(root);
  assert.equal(a.status, 0, a.stderr);
  assert.match(a.json.teamId, /^\d{12}(?:-\d+)?$/u);
  assert.equal(teamAt(root, a.json.teamId).plan, "");
  assert.match(a.json.notice, /CLAUDE_CODE_SESSION_ID/u);
  const c1 = create(root, ["--plan", "plan/copilot.md"]);
  const c2 = create(root, ["--plan", "plan/copilot.md"]);
  assert.deepEqual([c1.json.teamId, c2.json.teamId], ["copilot-2", "copilot-3"]);
  // 進行中のチームの文字を飛ばす。
  assert.deepEqual([a.json.teamLetter, c1.json.teamLetter, c2.json.teamLetter], ["A", "B", "C"]);
  clean(root);
});

test("create：完了したチームの文字は使い直し、進行中のチームの文字は飛ばす", () => {
  const root = emptyRoot(["p.md"]);
  for (const [id, status, teamLetter] of [["old", "done", "A"], ["live", "active", "B"]]) {
    mkdirSync(join(root, "plan", ".dispatch", id), { recursive: true });
    writeFileSync(join(root, "plan", ".dispatch", id, "team.json"), JSON.stringify({ teamId: id, status, teamLetter, workers: [] }));
  }
  assert.equal(create(root, ["--plan", "plan/p.md"]).json.teamLetter, "A");
  assert.equal(create(root, ["--plan", "plan/p.md"]).json.teamLetter, "C");
  clean(root);
});

test("create：baselineStatus から plan/.dispatch/ の行を除く", (t) => {
  if (spawnSync("git", ["--version"]).status !== 0) return t.skip("git が無い");
  const root = emptyRoot(["p.md"]);
  spawnSync("git", ["init", "-q"], { cwd: root });
  writeFileSync(join(root, "a.txt"), "a");
  mkdirSync(join(root, "plan", ".dispatch", "x"), { recursive: true });
  writeFileSync(join(root, "plan", ".dispatch", "x", "f.txt"), "x");
  writeFileSync(join(root, ".gitignore"), "");
  spawnSync("git", ["add", "plan/p.md"], { cwd: root });
  const r = create(root, ["--plan", "plan/p.md"]);
  assert.equal(r.status, 0, r.stderr);
  const lines = teamAt(root, "p").baselineStatus;
  assert.ok(lines.includes("?? a.txt"), lines.join("|"));
  assert.ok(lines.includes("A  plan/p.md"), lines.join("|"));
  assert.ok(!lines.some((l) => l.includes("plan/.dispatch/")), lines.join("|"));
  clean(root);
});

test("create：maxAgents を引数、環境変数、既定の順に決め、無視した値を notice に出す", () => {
  const root = emptyRoot(["p.md"]);
  assert.equal(create(root, ["--plan", "plan/p.md", "--max-agents", "3"], { PLAN_DISPATCH_MAX_AGENTS: "5" }).json.maxAgents, 3);
  assert.equal(create(root, ["--plan", "plan/p.md"], { PLAN_DISPATCH_MAX_AGENTS: "5" }).json.maxAgents, 5);
  const r = create(root, ["--plan", "plan/p.md", "--max-agents", "0"], { PLAN_DISPATCH_MAX_AGENTS: "x" });
  assert.equal(r.json.maxAgents, 10);
  assert.match(r.json.notice, /--max-agents の値（0）.*PLAN_DISPATCH_MAX_AGENTS の値（x）/u);
  clean(root);
});

test("create：ワーカーとして参加中か、自分がリーダーの進行中のチームがあれば終了コード2。--new で作れる", () => {
  const root = emptyRoot(["p.md"]);
  mkdirSync(join(root, "plan", ".dispatch", "w"), { recursive: true });
  writeFileSync(join(root, "plan", ".dispatch", "w", "team.json"), JSON.stringify({ teamId: "w", status: "active", teamLetter: "A", leaderSessionId: "x", workers: [{ id: "WA01", sessionId: "sidW" }] }));
  const asWorker = create(root, ["--plan", "plan/p.md", "--new"], { CLAUDE_CODE_SESSION_ID: "sidW" });
  assert.equal(asWorker.status, 2);
  assert.match(asWorker.stderr, /ワーカーとして参加している/u);
  assert.ok(create(root, ["--plan", "plan/p.md"], { CLAUDE_CODE_SESSION_ID: "sidL" }).json);
  const again = create(root, ["--plan", "plan/p.md"], { CLAUDE_CODE_SESSION_ID: "sidL" });
  assert.equal(again.status, 2);
  assert.match(again.stderr, /--new/u);
  assert.equal(create(root, ["--plan", "plan/p.md", "--new"], { CLAUDE_CODE_SESSION_ID: "sidL" }).json.teamId, "p-2");
  clean(root);
});

test("create：日本語のPlanのファイル名と、--sessions の区切りと、引数の誤り", () => {
  const root = emptyRoot(["計画.md", "p.md"]);
  const r = create(root, ["--plan", "plan/計画.md"]);
  assert.equal(r.status, 2);
  assert.ok(!existsSync(join(root, "plan", ".dispatch")) || readdirSync(join(root, "plan", ".dispatch")).filter((n) => !n.endsWith(".lock")).length === 0);
  // 区切りは , だけで、、を含む名前は1つの名前にする。
  const s = spawnSync(process.execPath, [SCRIPT, root, "-", "create", "--leader", "me", "--ref", "r", "--sessions", "me,ほか、名前", "--invoked-as", "/plan-dispatch", "--plan", "plan/p.md"], { encoding: "utf8", env: { ...process.env, CLAUDE_CODE_SESSION_ID: "" } });
  assert.equal(s.status, 0, s.stderr);
  assert.deepEqual(teamAt(root, "p").sessionsAtStart, ["me", "ほか、名前"]);
  assert.equal(teamAt(root, "p").invokedAs, "/plan-dispatch");
  assert.equal(create(root, ["--plan", "plan/none.md"]).status, 1);
  assert.equal(run(root, "202612190000", ...createArgs).status, 1);
  const noLeader = spawnSync(process.execPath, [SCRIPT, root, "-", "create", "--ref", "r", "--sessions", "me", "--invoked-as", "x"], { encoding: "utf8" });
  assert.equal(noLeader.status, 1);
  clean(root);
});

test("create：同時に実行しても、チームIDとチームの文字が重ならない", async () => {
  const root = emptyRoot(["p.md"]);
  const one = () =>
    new Promise((ok) => {
      const env = { ...process.env };
      delete env.CLAUDE_CODE_SESSION_ID;
      const c = spawn(process.execPath, [SCRIPT, root, "-", ...createArgs, "--plan", "plan/p.md"], { env });
      let out = "";
      c.stdout.on("data", (d) => (out += d));
      c.on("close", (code) => ok({ code, json: code === 0 ? JSON.parse(out.split("\n")[0]) : null }));
    });
  const rs = await Promise.all([one(), one(), one()]);
  assert.deepEqual(rs.map((r) => r.code), [0, 0, 0]);
  assert.equal(new Set(rs.map((r) => r.json.teamId)).size, 3);
  assert.equal(new Set(rs.map((r) => r.json.teamLetter)).size, 3);
  clean(root);
});

test("引数の誤りと、読めないファイルは終了コード1", () => {
  const root = setup({ tasks: [task("T01")] });
  assert.equal(up(root, "nope").status, 1);
  assert.equal(up(root, "assign").status, 1);
  assert.equal(up(root, "assign", "T01", "WA01", "WA02").status, 1);
  assert.equal(up(root, "add", "T02", "--title").status, 1);
  assert.equal(up(root, "close", "T01", "--bad", "x").status, 1);
  assert.equal(run(root, "nosuchteam", "status", "done").status, 1);
  writeFileSync(join(root, "plan", ".dispatch", TEAM_ID, "team.json"), "{");
  assert.equal(up(root, "status", "done").status, 1);
  clean(root);
});

test("ロック：新しいロックは外れるまで待ち、古いロックは消して書く", async () => {
  const root = setup({ tasks: [task("T01")] });
  const lock = join(root, "plan", ".dispatch", TEAM_ID, "team.json.lock");
  writeFileSync(lock, "{}");
  const old = (Date.now() - 60_000) / 1000;
  utimesSync(lock, old, old);
  assert.equal(up(root, "status", "done").status, 0, "古いロックは消す");
  assert.ok(!existsSync(lock));
  writeFileSync(lock, "{}");
  const child = spawn(process.execPath, [SCRIPT, root, TEAM_ID, "status", "stopped"]);
  const exited = new Promise((res) => child.on("exit", res));
  await new Promise((res) => setTimeout(res, 300));
  assert.equal(team(root).status, "done", "ロックが外れるまで書かない");
  rmSync(lock);
  assert.equal(await exited, 0);
  assert.equal(team(root).status, "stopped");
  clean(root);
});

test("同時に実行しても、両方の変更が残る", async () => {
  const root = setup({ tasks: [task("T01"), task("T02")] });
  const go = (...args) => new Promise((res) => spawn(process.execPath, [SCRIPT, root, TEAM_ID, ...args]).on("exit", res));
  const codes = await Promise.all([go("ask", "T01", "Aか"), go("ask", "T02", "Bか"), go("ask", "-", "Cか"), go("ask", "-", "Dか")]);
  assert.deepEqual(codes, [0, 0, 0, 0]);
  assert.deepEqual(team(root).asks.map((a) => a.id).sort(), ["Q01", "Q02", "Q03", "Q04"]);
  clean(root);
});

// ---- new ----

const BODY = "成り立たせること。\n\n## 編集してよいファイル\n\n- `src/a.mjs`\n\n## 完了の条件\n\n- 直る\n\n## 補足\n\n```bash\n# コメント\n## 結果\n```\n\n## 確認の方法\n\n- `node x.mjs`\n";
const tasksDir = (root) => join(root, "plan", ".dispatch", TEAM_ID, "tasks");
function newTask(root, extra = [], { body = BODY, node = [] } = {}) {
  const r = spawnSync(process.execPath, [...node, SCRIPT, root, TEAM_ID, "new", "--title", "新しい題名", "--problem", "困る", "--approach", "直す", "--body", "-", ...(extra.includes("--goal") ? [] : ["--goal", "merged"]), ...extra], { encoding: "utf8", input: body, env: { ...process.env, CLAUDE_CONFIG_DIR: NO_CONFIG } });
  return { ...r, json: r.status === 0 ? JSON.parse(r.stdout.split("\n")[0]) : null, message: r.stdout.split("\n").filter(Boolean).slice(1) };
}

test("new：タスクのファイルと tasks[] を同じ内容で作り、本文のほかの節を残す", () => {
  const root = setup({ tasks: [task("T01", { status: "done", title: "前のタスク" })] });
  const r = newTask(root, ["--depends", "T01", "--chain", "T01"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json, { op: "new", task: "T02", file: join(tasksDir(root), "T02.md").replace(/\\/gu, "/"), goal: "merged", dependsOn: ["T01"], worker: "", chain: "T01" });
  assert.deepEqual(r.message, []);
  assert.deepEqual(T(root, "T02"), task("T02", { title: "新しい題名", problem: "困る", approach: "直す", dependsOn: ["T01"], chain: "T01" }));
  const md = readFileSync(r.json.file, "utf8");
  assert.deepEqual(
    md.split("\n").filter((l) => /^#{1,3} /u.test(l)),
    ["# T02：新しい題名", "## 目的", "## 編集してよいファイル", "## 先に終わる必要があるタスク", "## 完了の条件", "## 補足", "# コメント", "## 結果", "## 確認の方法", "## 結果", "### 要約", "### 変えたファイル", "### 範囲の外で残った作業"],
  );
  assert.match(md, /## 目的\n\n- 問題：困る\n- 対応方針：直す\n\n成り立たせること。\n/u);
  assert.match(md, /- `T01`（前のタスク）/u);
  clean(root);
});

test("new：番号は team.json と残ったファイルの続きにし、T99 の次は T100 にする", () => {
  const root = setup({ tasks: [task("T01", { status: "done" })] }, { T04: taskMd("T04") });
  assert.equal(newTask(root).json.task, "T05");
  writeFileSync(join(tasksDir(root), "T99.md"), taskMd("T99"));
  assert.equal(newTask(root, ["--overlap-ok"]).json.task, "T100");
  assert.equal(newTask(root, ["--overlap-ok"]).json.task, "T101");
  clean(root);
});

test("new --assign：割り当てまで行い、メッセージを出す。割り当てられなければ、タスクもファイルも作らない", () => {
  const root = setup({ workers: [worker("WA01"), worker("WA02", { status: "gone" })] });
  const no = newTask(root, ["--assign", "WA02"]);
  assert.equal(no.status, 2);
  assert.match(no.stderr, /割り当てられない/u);
  assert.deepEqual(readdirSync(tasksDir(root)), []);
  assert.deepEqual(team(root).tasks, []);
  const r = newTask(root, ["--assign", "WA01"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.worker, "WA01");
  assert.deepEqual(r.message, [`plan-dispatch ${TEAM_ID} assign T01`, r.json.file]);
  assert.equal(T(root, "T01").status, "assigned");
  assert.equal(W(root, "WA01").lastRequest.task, "T01");
  clean(root);
});

test("new：編集してよいファイルが終わっていないタスクと重なれば止め、--depends（間接も）と --overlap-ok で作れる", () => {
  const root = setup(
    { tasks: [task("T01"), task("T02", { dependsOn: ["T01"] }), task("T03", { status: "done" })] },
    { T01: taskMd("T01", { edit: ["`src/`"] }), T02: taskMd("T02", { edit: ["`docs/x.md`", "文章での指定"] }), T03: taskMd("T03") },
  );
  const no = newTask(root);
  assert.equal(no.status, 2);
  assert.match(no.stderr, /T01：src\/a\.mjs/u);
  assert.doesNotMatch(no.stderr, /T03/u);
  assert.equal(existsSync(join(tasksDir(root), "T04.md")), false);
  assert.equal(newTask(root, ["--depends", "T02"]).status, 0, "T01 は T02 を通して先に終わる");
  const ok = newTask(root, ["--overlap-ok"]);
  assert.match(ok.json.notice, /T02の編集してよいファイルに、パスを読み取れない行がある（文章での指定）/u);
  assert.match(ok.json.notice, /重なる編集してよいファイルがある（T01：src\/a\.mjs \/ T04：src\/a\.mjs）/u);
  clean(root);
});

test("new：本文の節の過不足と、読めない本文を止める", () => {
  const root = setup();
  const cases = [
    [BODY.replace("## 確認の方法", "## 確認"), 2, /確認の方法/u],
    [BODY.replace("- 直る", ""), 2, /完了の条件/u],
    [`${BODY}\n## 結果\n\nx\n`, 2, /スクリプトが書く節（結果）/u],
    [`# T09：題名\n\n${BODY}`, 2, /題名の見出し/u],
    [`${BODY}\n## 補足\n\nx\n`, 2, /同じ名前の節（補足）/u],
    ["", 2, /編集してよいファイル/u],
    [Buffer.from([0x82, 0xa0]), 1, /UTF-8/u],
  ];
  for (const [body, status, re] of cases) {
    const r = newTask(root, [], { body });
    assert.equal(r.status, status, r.stderr);
    assert.match(r.stderr, re);
  }
  assert.deepEqual(readdirSync(tasksDir(root)), []);
  assert.equal(up(root, "new", "--title", "題名", "--problem", "p", "--approach", "a", "--body", join(root, "none.md")).status, 1);
  clean(root);
});

test("new：team.json を書けなければ、作ったタスクのファイルを消す", () => {
  const root = setup();
  const hook = join(root, "fail.cjs");
  writeFileSync(hook, 'const fs = require("fs"); const orig = fs.renameSync; fs.renameSync = (a, b) => { if (String(b).endsWith("team.json")) throw Object.assign(new Error("書けない"), { code: "EIO" }); return orig(a, b); }; require("module").syncBuiltinESMExports();');
  const before = JSON.stringify(team(root));
  const r = newTask(root, [], { node: ["--require", hook] });
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /書けない/u);
  assert.deepEqual(readdirSync(tasksDir(root)), []);
  assert.equal(JSON.stringify(team(root)), before);
  clean(root);
});

test("new：同時に実行しても、番号が重ならない", async () => {
  const root = setup();
  const body = join(root, "body.md");
  writeFileSync(body, BODY);
  const codes = await Promise.all(
    [1, 2, 3].map((n) => new Promise((done) => spawn(process.execPath, [SCRIPT, root, TEAM_ID, "new", "--title", `題名${n}`, "--problem", "p", "--approach", "a", "--goal", "merged", "--overlap-ok", "--body", body]).on("close", done))),
  );
  assert.deepEqual(codes, [0, 0, 0]);
  assert.deepEqual(team(root).tasks.map((t) => t.id), ["T01", "T02", "T03"]);
  assert.deepEqual(readdirSync(tasksDir(root)).sort(), ["T01.md", "T02.md", "T03.md"]);
  for (const t of team(root).tasks) assert.match(readFileSync(join(tasksDir(root), `${t.id}.md`), "utf8"), new RegExp(`^# ${t.id}：${t.title}$`, "mu"));
  clean(root);
});

// ---- sync ----

const agents = (self, rows, total = rows.length) =>
  [`This session is ${self} — the name other sessions use to message it (it is not listed below).`, "", `Peer sessions (${total}):`, ...rows.map(([name, status = "idle"]) => `  ${name}  ·  interactive  ·  ${status}  ·  started 1d ago`), ""].join("\n");
// セッションの記録。動いているセッションとみなされるように、pid はこのテストのプロセスのものにする。null なら記録を置かない。
function sync(root, text, records, { id = "lead" } = {}) {
  const config = join(root, "config");
  rmSync(config, { recursive: true, force: true });
  if (records !== null) {
    mkdirSync(join(config, "sessions"), { recursive: true });
    records.forEach(([name, sessionId, cwd = root, pid = process.pid], i) => writeFileSync(join(config, "sessions", `${i}.json`), JSON.stringify({ name, sessionId, cwd, pid })));
  }
  const env = { ...process.env, CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_SESSION_ID: id };
  const r = spawnSync(process.execPath, [SCRIPT, root, TEAM_ID, "sync", "--agents", "-"], { encoding: "utf8", input: text, env });
  return { ...r, json: r.status === 0 ? JSON.parse(r.stdout) : null };
}
const LEAD = { leader: "leader", leaderRef: "l1", leaderSessionId: "lead", teamLetter: "A", sessionsAtStart: ["leader", "old"] };

test("sync：参照の変更、/rename、両方の変更を、同じセッションなら書き直す", () => {
  const root = setup({ ...LEAD, workers: [worker("WA01", { ref: "a1", sessionId: "s1" }), worker("WA02", { ref: "b1", sessionId: "s2" }), worker("WA03", { ref: "c1", sessionId: "s3" }), worker("WA04", { session: "copilot", ref: "", sessionId: "" }), worker("WA05", { status: "gone", ref: "e1" })] });
  const r = sync(root, agents("boss [l2]", [["WA01 [a2]"], ["名前 [x] [b1]"], ["skills-3 [c2]"]]), [["boss", "lead"], ["WA01", "s1"], ["名前 [x]", "s2"], ["skills-3", "s3"]]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json.updated.map((u) => [u.target, u.to.session, u.to.ref]), [["leader", "boss", "l2"], ["WA01", "WA01", "a2"], ["WA02", "名前 [x]", "b1"], ["WA03", "skills-3", "c2"]]);
  assert.deepEqual([r.json.missing, r.json.unsure, r.json.stalled, r.json.candidates], [[], [], [], []]);
  assert.deepEqual([team(root).leader, team(root).leaderRef, W(root, "WA03").session, W(root, "WA03").ref], ["boss", "l2", "skills-3", "c2"]);
  assert.deepEqual(W(root, "WA04"), worker("WA04", { session: "copilot", ref: "", sessionId: "" }), "Copilotのワーカーは変えない");
  assert.equal(sync(root, agents("boss [l2]", [["WA01 [a2]"]]), [["boss", "lead"]]).json.updated.length, 0);
  clean(root);
});

test("sync：同じ名前が2つか、同じ名前の別のセッションなら書き換えず、いないワーカーは担当中のタスクと一緒に示す", () => {
  const workers = [worker("WA01", { ref: "a1", sessionId: "s1" }), worker("WA02", { ref: "b1", sessionId: "s2" }), worker("WA03", { ref: "c1", sessionId: "s3", status: "working", task: "T01" })];
  const root = setup({ ...LEAD, workers, tasks: [task("T01", { status: "assigned", worker: "WA03" })] });
  // 動いていないプロセスの記録（WA03）は、無いものとして扱う。
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  const records = [["leader", "lead"], ["WA01", "s1"], ["WA01", "s9"], ["WA02", "s8"], ["WA03", "s3", root, dead]];
  const r = sync(root, agents("leader [l1]", [["WA01 [a2]"], ["WA01 [a3]"], ["WA02 [b2]", "busy"]]), records);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json.updated, []);
  assert.deepEqual(r.json.unsure.map((u) => u.worker), ["WA01", "WA02"]);
  assert.match(r.json.unsure[1].reason, /別のセッション/u);
  assert.deepEqual(r.json.missing, [{ worker: "WA03", session: "WA03", tasks: ["T01"] }]);
  assert.deepEqual(team(root).workers, workers);
  // 一覧の一部しか無ければ、いないとは決めない。
  const part = sync(root, agents("leader [l1]", [["WA01 [a1]"]], 5), records);
  assert.deepEqual(part.json.missing, []);
  assert.match(part.json.notice, /5件のうち、1件/u);
  clean(root);
});

test("sync：セッションの記録が無ければ、参照が一致したセッションだけを扱い、候補を出さない", () => {
  const root = setup({ ...LEAD, workers: [worker("WA01", { ref: "a1", sessionId: "s1" }), worker("WA02", { ref: "b1", sessionId: "s2" })] });
  const r = sync(root, agents("leader [l1]", [["新しい名前 [a1]"], ["WA02 [b2]"], ["WA03 [d1]"]]), null);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(W(root, "WA01").session, "新しい名前");
  assert.deepEqual(r.json.unsure.map((u) => u.worker), ["WA02"]);
  assert.equal("candidates" in r.json, false);
  assert.match(r.json.notice, /セッションの記録/u);
  clean(root);
});

test("sync：リーダーでないセッションは終了コード2、一覧を読み取れなければ終了コード1で、何も書かない", () => {
  const root = setup({ ...LEAD });
  const path = join(root, "plan", ".dispatch", TEAM_ID, "team.json");
  const before = readFileSync(path, "utf8");
  assert.equal(sync(root, agents("leader [l2]", []), [], { id: "other" }).status, 2);
  assert.equal(sync(root, agents("別の名前 [l9]", []), [], { id: "" }).status, 2, "IDが無ければ、名前と参照で比べる");
  assert.equal(sync(root, "読めない一覧\n", []).status, 1);
  assert.equal(readFileSync(path, "utf8"), before);
  assert.equal(sync(root, agents("leader [l2]", []), [], { id: "" }).status, 0);
  clean(root);
});

test("sync：招待の候補に、名前がワーカーIDならそのIDを、ほかには空いている番号を振る", () => {
  const root = setup({ ...LEAD, workers: [worker("WA01", { ref: "a1", sessionId: "s1" }), worker("WA02", { ref: "b0", sessionId: "s0", status: "gone" })] });
  const other = join(root, "plan", ".dispatch", "other");
  mkdirSync(other);
  writeFileSync(join(other, "team.json"), JSON.stringify({ version: 1, teamId: "other", status: "done", leader: "x", leaderRef: "x1", workers: [worker("WB01", { ref: "f1", sessionId: "s7" })], tasks: [] }));
  const rows = [["WA01 [a1]"], ["old [c1]"], ["tab-1 [d1]"], ["WA02 [e1]"], ["WB01 [f1]"], ["作業中 [g1]", "busy"], ["WA04 [h1]"], ["tab-2 [i1]"]];
  const r = sync(root, agents("leader [l1]", rows), [["leader", "lead"], ["WA01", "s1"], ["tab-1", "s2"], ["WA02", "s3"], ["WA04", "s4"], ["tab-2", "s5", tmpdir()]]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json.candidates, [
    { worker: "WA05", session: "tab-1", ref: "d1", named: false, otherFolder: false },
    { worker: "WA02", session: "WA02", ref: "e1", named: true, otherFolder: false },
    { worker: "WA04", session: "WA04", ref: "h1", named: true, otherFolder: false },
    { worker: "WA06", session: "tab-2", ref: "i1", named: false, otherFolder: true },
  ]);
  clean(root);
});

test("sync：止まっていて、依頼に応える報告も結果も無いワーカーを stalled に出す", () => {
  const request = (task, kind = "assign") => ({ kind, task, answered: false, sentAt: "2026-12-07T00:00:00.000Z" });
  const root = setup(
    { ...LEAD, workers: [worker("WA01", { ref: "a", lastRequest: request("T01") }), worker("WA02", { ref: "b", lastRequest: request("T02") }), worker("WA03", { ref: "c", lastRequest: request("T01") }), worker("WA04", { ref: "d", lastRequest: request("", "invite") }), worker("WA05", { ref: "e", lastRequest: { ...request("T01"), answered: true } })] },
    { T01: taskMd("T01"), T02: taskMd("T02", { changed: ["`src/a.mjs`"] }) },
  );
  const r = sync(root, agents("leader [l1]", [["WA01 [a]"], ["WA02 [b]"], ["WA03 [c]", "busy"], ["WA04 [d]"], ["WA05 [e]"]]), [["leader", "lead"]]);
  assert.deepEqual(r.json.stalled, [{ worker: "WA01", kind: "assign", task: "T01" }, { worker: "WA04", kind: "invite", task: "" }]);
  // 結果が依頼より前に書かれたものなら、応えたとみなさない。
  utimesSync(join(tasksDir(root), "T02.md"), new Date("2026-12-06"), new Date("2026-12-06"));
  assert.deepEqual(sync(root, agents("leader [l1]", [["WA02 [b]"]]), [["leader", "lead"]]).json.stalled, [{ worker: "WA02", kind: "assign", task: "T02" }]);
  clean(root);
});

test("new --chain と chain：一連のタスクの、作業を終えた最も新しい前のタスクを dependsOn にも書く", () => {
  const root = setup({
    tasks: [
      task("T01", { status: "done", goal: "planned", chain: "T01" }),
      task("T02", { status: "done", goal: "planned", chain: "T01", dependsOn: ["T01"] }),
      // 同じPlanの実装を並行して進めるタスク。作業中の T03 には依存させない。
      task("T03", { status: "assigned", worker: "WA01", chain: "T01", dependsOn: ["T02"] }),
      task("T05", { status: "done", goal: "planned" }),
      task("T06", { status: "done", goal: "planned" }),
      task("T07", { status: "done", goal: "planned" }),
    ],
  });
  const a = newTask(root, ["--chain", "T01"]);
  assert.equal(a.status, 0, a.stderr);
  assert.deepEqual(a.json.dependsOn, ["T02"]);
  // --depends で同じタスクを指定しても、重ねて足さない。
  const b = newTask(root, ["--chain", "T01", "--depends", "T02", "--overlap-ok"]);
  assert.equal(b.status, 0, b.stderr + b.stdout);
  assert.deepEqual(b.json.dependsOn, ["T02"]);
  // 作った後のタスクを結び付ける。tasks[] の順に、作業を終えた前のタスクを足す。最初のタスクには足さない。
  const c = up(root, "chain", "T05", "T06", "T07");
  assert.equal(c.status, 0, c.stderr);
  assert.deepEqual(c.json.depends, [{ task: "T06", dependsOn: "T05" }, { task: "T07", dependsOn: "T06" }]);
  assert.deepEqual(T(root, "T05").dependsOn, []);
  assert.deepEqual(T(root, "T07").dependsOn, ["T06"]);
  // 同じ操作を2回行っても、値は変わらない。
  assert.deepEqual(up(root, "chain", "T05", "T06", "T07").json.depends, []);
  assert.deepEqual(T(root, "T07").dependsOn, ["T06"]);
  clean(root);
});

test("new --chain：作業を終えた前のタスクが無ければ dependsOn に書かず、割り当てを待たせない", () => {
  const root = setup({ workers: [worker("WA01"), worker("WA02")], tasks: [task("T01", { status: "assigned", worker: "WA01", goal: "planned" })] });
  const a = newTask(root, ["--chain", "T01", "--assign", "WA02"]);
  assert.equal(a.status, 0, a.stderr);
  assert.deepEqual(a.json.dependsOn, []);
  assert.equal(T(root, "T02").status, "assigned");
  clean(root);
});

test("depends：作ったあとのタスクに dependsOn を足し、無いタスク、自分自身、輪は終了コード2", () => {
  const root = setup({ tasks: [task("T01", { status: "done", goal: "planned" }), task("T02", { dependsOn: ["T03"] }), task("T03")] });
  const a = up(root, "depends", "T03", "T01");
  assert.equal(a.status, 0, a.stderr);
  assert.deepEqual(a.json, { op: "depends", task: "T03", dependsOn: ["T01"], added: ["T01"] });
  assert.deepEqual(up(root, "depends", "T03", "T01").json.added, [], "既にあれば足さない");
  for (const [args, message] of [
    [["T03", "T09"], /T09が team\.json に無い/u],
    [["T03", "T03"], /自分自身/u],
    [["T03", "T02"], /輪になる/u],
  ]) {
    const r = up(root, "depends", ...args);
    assert.equal(r.status, 2, args.join(" "));
    assert.match(r.stderr, message);
  }
  assert.deepEqual(T(root, "T03").dependsOn, ["T01"]);
  assert.equal(up(root, "depends", "T03").status, 1);
  clean(root);
});

test("new：作業を終えたPlanのタスクと同じPlanのファイルを編集するのに --chain が無ければ、notice で知らせる", () => {
  const plan = "`plan/20261201_x.md`";
  const root = setup(
    { tasks: [task("T01", { status: "done", goal: "planned", chain: "T01" }), task("T02", { status: "done", goal: "planned", chain: "T01" })] },
    { T01: taskMd("T01", { edit: [plan] }), T02: taskMd("T02", { edit: [plan] }) },
  );
  const body = BODY.replace("- `src/a.mjs`", `- ${plan}`);
  const a = newTask(root, ["--goal", "planned"], { body });
  assert.equal(a.status, 0, a.stderr);
  assert.match(a.json.notice, /作業を終えたPlanのタスク（T01、T02）と同じPlanのファイルを編集する。そのPlanの続きのタスクなら、chain T01 T03 で一連のタスクに結び付ける/u);
  const b = newTask(root, ["--goal", "planned", "--chain", "T01", "--overlap-ok"], { body });
  assert.equal(b.status, 0, b.stderr + b.stdout);
  assert.doesNotMatch(b.json.notice ?? "", /同じPlanのファイル/u);
  // Planのファイルを編集しないタスクには出さない。
  assert.equal(newTask(root).json.notice, undefined);
  clean(root);
});

// ---- commit --from-git、pr --gh、merged --gh ----

const hasGit = spawnSync("git", ["--version"]).status === 0;
const git = (root, ...args) => {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};
const writeAt = (root, path, text = "x\n") => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
// 偽の gh。prs は PR の番号から { state, files } への対応。無い番号は、読めない（終了コード1）。
function fakeGh(root, prs) {
  const path = join(root, "gh.mjs");
  writeFileSync(path, `const prs = ${JSON.stringify(prs)};\nconst [, , , , n, , field] = process.argv;\nconst pr = prs[n];\nif (pr === undefined) process.exit(1);\nconsole.log(JSON.stringify(field === "state" ? { state: pr.state } : field === "commits" ? { commits: (pr.commits ?? []).map((c) => ({ oid: c.sha, messageHeadline: c.subject })) } : { files: (pr.files ?? []).map((path) => ({ path })) }));\n`);
  return path;
}
const upGh = (root, gh, ...args) => {
  const r = spawnSync(process.execPath, [SCRIPT, root, TEAM_ID, ...args], { encoding: "utf8", env: { ...process.env, PLAN_DISPATCH_GH: gh } });
  return { ...r, json: r.status === 0 ? JSON.parse(r.stdout.split("\n")[0]) : null };
};
const teamText = (root) => readFileSync(join(root, "plan", ".dispatch", TEAM_ID, "team.json"), "utf8");

test("commit --from-git：同じファイルを変えたタスクをまとめて選び、残りのあるタスク、戻したタスク、読めないタスク、どのタスクにも無いファイルを分ける", (t) => {
  if (!hasGit) return t.skip("git が無い");
  const implemented = (id, extra = {}) => task(id, { status: "done", delivery: "implemented", ...extra });
  // ルートの外の絶対パス（worktree）。C:/ で書くと、Linux では絶対パスと判定されないので、動かしている OS の一時ディレクトリから作る。
  const elsewhere = join(tmpdir(), "elsewhere", "worktree", "src", "a.mjs").replace(/\\/gu, "/");
  const root = setup(
    { tasks: [implemented("T01"), implemented("T02"), implemented("T03"), implemented("T04"), implemented("T05"), implemented("T06"), implemented("T07", { goal: "implemented" }), implemented("T08"), task("T09", { status: "done", delivery: "committed" })] },
    {
      T01: taskMd("T01", { changed: ["`src/a.mjs`"] }),
      T02: taskMd("T02", { changed: ["`src/a.mjs`", "`src/new.mjs`"] }),
      T03: taskMd("T03", { changed: ["`src/b.mjs`", "`src/c.mjs`"] }),
      T04: taskMd("T04", { changed: ["`src/d.mjs`"] }),
      T05: taskMd("T05", { changed: ["`plan/20261223_x.md`"] }),
      T06: taskMd("T06", { changed: ["なし"] }),
      T07: taskMd("T07", { changed: ["`src/a.mjs`"] }),
      T08: taskMd("T08", { changed: [`\`${elsewhere}\``] }),
      T09: taskMd("T09", { changed: ["`src/a.mjs`"] }),
    },
  );
  git(root, "init", "-q");
  git(root, "config", "user.email", "a@example.com");
  git(root, "config", "user.name", "a");
  writeFileSync(join(root, ".gitignore"), "plan/\n");
  // 名前の変更を、同じ内容の別のファイルと取り違えて検出させないように、ファイルごとに内容を変える。
  for (const p of ["src/a.mjs", "src/b.mjs", "src/c.mjs", "src/d.mjs", "src/old.mjs"]) writeAt(root, p, `${p}\n`);
  git(root, "add", ".");
  git(root, "commit", "-qm", "最初");
  // T04 の変更は戻したので、コミットにも git status にも出ない。T03 の src/c.mjs は、コミットせずに残っている。
  writeAt(root, "src/a.mjs", "a2\n");
  writeAt(root, "src/b.mjs", "b2\n");
  writeAt(root, "src/e.mjs", "e\n");
  git(root, "mv", "src/old.mjs", "src/new.mjs");
  git(root, "add", "src/a.mjs", "src/b.mjs", "src/e.mjs");
  git(root, "commit", "-qm", "変更");
  writeAt(root, "src/c.mjs", "c2\n");
  const r = up(root, "commit", "--from-git");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json.tasks, ["T01", "T02"]);
  assert.deepEqual(r.json.partial, [{ task: "T03", remaining: ["src/c.mjs"] }]);
  assert.deepEqual(r.json.unparsed.map((u) => u.task), ["T05", "T06", "T08"]);
  assert.match(r.json.unparsed[2].reason, /ルートの外/u);
  assert.deepEqual(r.json.unmatched, ["src/e.mjs"]);
  assert.deepEqual(team(root).tasks.map((x) => x.delivery), ["committed", "committed", "implemented", "implemented", "implemented", "implemented", "implemented", "implemented", "committed"]);
  // 選んだタスクに、タスクのファイルを変えたコミットを記録する（pr --gh が比べる）。T02 は、名前を変えた src/new.mjs で当てはまる。
  const head = { sha: git(root, "rev-parse", "HEAD").trim(), subject: "変更" };
  assert.deepEqual(team(root).tasks.slice(0, 3).map((x) => x.commits), [[head], [head], undefined]);
  // タスクのファイルの無いコミットでは、選ばれるタスクが無いので終了コード2で、何も書かない。
  writeAt(root, "docs/z.md");
  git(root, "add", "docs/z.md");
  git(root, "commit", "-qm", "文書");
  const before = teamText(root);
  const none = up(root, "commit", "--from-git");
  assert.equal(none.status, 2);
  assert.match(none.stderr, /入ったタスクが無い/u);
  assert.equal(teamText(root), before);
  // 範囲の指定。残っていた src/c.mjs をコミットしたあとの、2つのコミットの範囲。
  git(root, "add", "src/c.mjs");
  git(root, "commit", "-qm", "残り");
  const range = up(root, "commit", "--from-git", "HEAD~2..HEAD");
  assert.equal(range.status, 0, range.stderr);
  assert.deepEqual(range.json.tasks, ["T03"], "残りが無くなれば選ぶ");
  assert.deepEqual(team(root).tasks[2].commits.map((c) => c.subject), ["残り"]);
  // タスクIDと一緒には受け付けない。範囲に無いコミットは終了コード1。
  assert.equal(up(root, "commit", "--from-git", "T04").status, 1);
  assert.equal(up(root, "commit", "--from-git", "no-such-commit").status, 1);
  clean(root);
});

test("commit --from-git：gitのリポジトリでなければ終了コード1で、何も書かない", () => {
  const root = setup({ tasks: [task("T01", { status: "done", delivery: "implemented" })] }, { T01: taskMd("T01", { changed: ["`src/a.mjs`"] }) });
  const before = teamText(root);
  assert.equal(up(root, "commit", "--from-git").status, 1);
  assert.equal(teamText(root), before);
  clean(root);
});

test("pr --gh：PRにすべて入るタスクに番号を足し、一部だけのタスク、PRのあるタスクを分ける。gh を読めなければ終了コード1", () => {
  const committed = (id, extra = {}) => task(id, { status: "done", delivery: "committed", ...extra });
  const root = setup(
    { tasks: [committed("T01", { commits: [{ sha: "a1", subject: "T01の変更" }] }), committed("T02", { commits: [{ sha: "b2", subject: "T02の変更" }] }), committed("T03", { prs: [50] }), committed("T04"), task("T05", { status: "done", delivery: "implemented" })] },
    {
      T01: taskMd("T01", { changed: ["`src/a.mjs`", "`src/b.mjs`"] }),
      T02: taskMd("T02", { changed: ["`src/a.mjs`", "`src/c.mjs`"] }),
      T03: taskMd("T03", { changed: ["`src/a.mjs`"] }),
      T04: taskMd("T04", { changed: ["`src/z.mjs`"] }),
      T05: taskMd("T05", { changed: ["`src/a.mjs`"] }),
    },
  );
  const gh = fakeGh(root, { 51: { files: ["src/a.mjs", "src/b.mjs", "docs/x.md"], commits: [{ sha: "a1", subject: "T01の変更" }] }, 52: { files: ["docs/y.md"] } });
  const r = upGh(root, gh, "pr", "51", "--gh");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([r.json.pr, r.json.tasks, r.json.partial, r.json.unmatched], [51, ["T01"], [{ task: "T02", missing: ["src/c.mjs"] }], ["docs/x.md"]]);
  assert.deepEqual([r.json.undecided, r.json.excluded], [[], []]);
  assert.deepEqual(team(root).tasks.map((x) => x.prs), [[51], [], [50], [], []]);
  const before = teamText(root);
  assert.equal(upGh(root, gh, "pr", "52", "--gh").status, 2, "入ったタスクが無い");
  assert.equal(upGh(root, gh, "pr", "53", "--gh").status, 1, "gh で読めない");
  assert.equal(upGh(root, gh, "pr", "51", "T02", "--gh").status, 1, "タスクIDと一緒には受け付けない");
  assert.equal(teamText(root), before);
  clean(root);
});

test("pr --gh：同じファイルを変えたタスクを、記録したコミットとPRのコミットで分け、決められないタスクを理由とともに出す", (t) => {
  if (!hasGit) return t.skip("git が無い");
  const committed = (id, extra = {}) => task(id, { status: "done", delivery: "committed", ...extra });
  const ids = ["T01", "T02", "T03", "T04", "T05", "T06"];
  const files = { T01: "src/a.mjs", T02: "src/a.mjs", T03: "src/a.mjs", T04: "src/a.mjs", T05: "src/a.mjs", T06: "src/z.mjs" };
  const root = setup({ tasks: ids.map((id) => committed(id)) }, Object.fromEntries(ids.map((id) => [id, taskMd(id, { changed: [`\`${files[id]}\``] })])));
  git(root, "init", "-q");
  git(root, "config", "user.email", "a@example.com");
  git(root, "config", "user.name", "a");
  writeFileSync(join(root, ".gitignore"), "plan/\n");
  const commitAs = (subject, content) => {
    writeAt(root, "src/a.mjs", content);
    git(root, "add", ".");
    git(root, "commit", "-qm", subject);
    return git(root, "rev-parse", "HEAD").trim();
  };
  // T01 のコミットは、PRに入らずに今のブランチに残る（ほかのブランチのタスク）。
  const onMain = commitAs("T01の変更", "1\n");
  // T03 のコミットは、PRを作る前に amend して件名も変えた（どのブランチにも無い）。T04 は、amend しても件名を変えていない。
  const amended = commitAs("T03の変更", "3\n");
  git(root, "commit", "--amend", "-qm", "T03の変更（直した）");
  const rebased = commitAs("T04の変更", "4\n");
  git(root, "commit", "--amend", "-qm", "T04の変更", "--allow-empty");
  const inPr = commitAs("T02の変更", "2\n");
  const json = JSON.parse(readFileSync(join(root, "plan", ".dispatch", TEAM_ID, "team.json"), "utf8"));
  const record = { T01: onMain, T02: inPr, T03: amended, T04: rebased };
  for (const x of json.tasks) if (record[x.id]) x.commits = [{ sha: record[x.id], subject: `${x.id}の変更` }];
  writeFileSync(join(root, "plan", ".dispatch", TEAM_ID, "team.json"), JSON.stringify(json, null, 2));
  // PR のコミットは、T02 のコミットと、T04 の件名を持つ別の sha（rebase のあと）と、T03 の直した件名。
  const gh = fakeGh(root, { 60: { files: ["src/a.mjs", "src/z.mjs"], commits: [{ sha: inPr, subject: "T02の変更" }, { sha: "f".repeat(40), subject: "T04の変更" }, { sha: "e".repeat(40), subject: "T03の変更（直した）" }] } });
  const r = upGh(root, gh, "pr", "60", "--gh");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json.tasks, ["T02", "T04", "T06"]);
  assert.deepEqual(r.json.excluded.map((x) => x.task), ["T01"]);
  assert.match(r.json.excluded[0].reason, /ほかのブランチにある/u);
  assert.deepEqual(r.json.undecided.map((x) => x.task), ["T03", "T05"]);
  assert.match(r.json.undecided[0].reason, /amend か rebase/u);
  assert.match(r.json.undecided[1].reason, /コミットの記録が無く、同じファイルを変えたタスク（T01、T02、T03、T04）/u);
  assert.deepEqual(team(root).tasks.map((x) => x.prs ?? []), [[], [60], [], [60], [], [60]]);
  clean(root);
});

test("merged --gh：PRがすべてマージされたタスクを記録し、閉じられたPRと開いているPRのタスクを分ける。一連のタスクを閉じる", () => {
  const committed = (id, prs, extra = {}) => task(id, { status: "done", delivery: "committed", prs, ...extra });
  const root = setup({
    tasks: [
      task("T01", { status: "done", delivery: "planned", goal: "planned", chain: "T01" }),
      committed("T02", [51], { chain: "T01" }),
      committed("T03", [51, 52]),
      committed("T04", [53]),
      task("T05", { status: "done", delivery: "implemented" }),
    ],
  });
  const gh = fakeGh(root, { 51: { state: "MERGED" }, 52: { state: "OPEN" }, 53: { state: "CLOSED" } });
  const r = upGh(root, gh, "merged", "--gh");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([r.json.tasks, r.json.open, r.json.closed], [["T02"], [{ task: "T03", prs: [52] }], [{ task: "T04", prs: [53] }]]);
  assert.deepEqual(r.json.chains, [{ chain: "T01", closed: ["T01"], waiting: [] }]);
  assert.equal(T(root, "T02").delivery, "merged");
  assert.equal(T(root, "T03").delivery, "committed");
  assert.equal(T(root, "T01").closed, true);
  // 記録するタスクが無くても、終了コード0。
  const again = upGh(root, gh, "merged", "--gh");
  assert.deepEqual([again.status, again.json.tasks], [0, []]);
  // どれかのPRの状態を読めなければ、何も書かずに終了コード1。
  const partial = fakeGh(root, { 52: { state: "MERGED" } });
  const before = teamText(root);
  assert.equal(upGh(root, partial, "merged", "--gh").status, 1);
  assert.equal(teamText(root), before);
  assert.equal(upGh(root, gh, "merged", "T03", "--gh").status, 1, "タスクIDと一緒には受け付けない");
  clean(root);
});

// ---- join の判定と next ----

// sync と同じく、セッションの記録を CLAUDE_CONFIG_DIR に置いて join を実行する。records が null なら記録を置かない。
function join_(root, args, records) {
  const config = join(root, "config");
  rmSync(config, { recursive: true, force: true });
  if (records !== null) {
    mkdirSync(join(config, "sessions"), { recursive: true });
    records.forEach(([name, sessionId, pid = process.pid], i) => writeFileSync(join(config, "sessions", `${i}.json`), JSON.stringify({ name, sessionId, cwd: root, pid })));
  }
  const r = spawnSync(process.execPath, [SCRIPT, root, TEAM_ID, "join", ...args], { encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: config } });
  return { ...r, json: r.status === 0 ? JSON.parse(r.stdout) : null };
}

test("join：動いているセッションが使っているワーカーIDと、二重の参加は終了コード2で、何も書かない", () => {
  const root = setup({ teamLetter: "A", workers: [worker("WA01", { sessionId: "s1" }), worker("WA02", { sessionId: "s2", status: "gone" })] });
  const before = teamText(root);
  const busy = join_(root, ["WA01", "tab", "s9"], [["WA01", "s1"]]);
  assert.equal(busy.status, 2);
  assert.match(busy.stderr, /動いているセッション（WA01）が使っている。空いているワーカーID: WA02/u);
  const twice = join_(root, ["WA03", "tab", "s1"], [["WA01", "s1"]]);
  assert.equal(twice.status, 2);
  assert.match(twice.stderr, /ワーカーWA01として参加している/u);
  assert.equal(teamText(root), before);
  // 前のセッションのプロセスが動いていなければ、タブを閉じたあとの参加し直しとして結び付け直す。
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  const again = join_(root, ["WA01", "tab", "s9"], [["WA01", "s1", dead], ["tab", "s9"]]);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(W(root, "WA01").sessionId, "s9");
  clean(root);
});

test("join：セッションの記録が無ければ書き換えて知らせ、Copilot、invited、gone のワーカーは判定しない", () => {
  const root = setup({ workers: [worker("WA01", { sessionId: "s1" }), worker("WA02", { sessionId: "s2", status: "invited" }), worker("WA03", { sessionId: "s3", status: "gone" }), worker("WA04", { session: "copilot", sessionId: "" })] });
  const r = join_(root, ["WA01", "tab", "s9"], null);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.json.notice, /確かめていない/u);
  const alive = [["WA02", "s2"], ["WA03", "s3"]];
  assert.equal(join_(root, ["WA02", "tab2", "s8"], alive).status, 0, "招待したワーカー");
  assert.equal(join_(root, ["WA03", "tab3", "s7"], alive).status, 0, "いなくなったワーカー");
  assert.equal(join_(root, ["WA04", "copilot", ""], alive).status, 0, "Copilot");
  clean(root);
});

test("join：next で、割り当て、送り直し、報告としての処理を決め、kind に最後の依頼の種類を出す", () => {
  const sentAt = "2026-12-20T00:00:00.000Z";
  const root = setup(
    {
      workers: [
        worker("WA01", { sessionId: "s1" }),
        worker("WA02", { sessionId: "s2", status: "working", task: "T02", lastRequest: { kind: "answer", task: "T02", answered: false, sentAt } }),
        worker("WA03", { sessionId: "s3", status: "working", task: "T03", lastRequest: { kind: "assign", task: "T03", answered: false, sentAt } }),
        worker("WA04", { sessionId: "s4", status: "working", task: "T04", lastRequest: { kind: "invite", task: "", answered: false } }),
        worker("WA05", { sessionId: "s5", status: "working", task: "T05", lastRequest: { kind: "assign", task: "T05", answered: true, sentAt } }),
      ],
      tasks: [task("T02", { status: "assigned", worker: "WA02" }), task("T03", { status: "assigned", worker: "WA03" }), task("T04", { status: "assigned", worker: "WA04" }), task("T05", { status: "blocked", worker: "WA05" })],
    },
    { T02: taskMd("T02"), T03: taskMd("T03", { changed: ["`src/a.mjs`"] }), T04: taskMd("T04") },
  );
  const next = (id, sid) => join_(root, [id, `tab-${id}`, sid], []).json.next;
  assert.deepEqual(next("WA01", "s1"), { action: "assign", task: "", kind: "" });
  assert.deepEqual(next("WA02", "s2"), { action: "resend", task: "T02", kind: "answer" });
  assert.deepEqual(next("WA03", "s3"), { action: "review", task: "T03", kind: "assign" });
  assert.deepEqual(next("WA04", "s4"), { action: "resend", task: "T04", kind: "" });
  assert.deepEqual(next("WA05", "s5"), { action: "review", task: "T05", kind: "assign" });
  // 結果の節が依頼より前に書かれていれば、送り直す。
  utimesSync(join(tasksDir(root), "T03.md"), new Date("2026-12-19"), new Date("2026-12-19"));
  assert.equal(next("WA03", "s3").action, "resend");
  clean(root);
});

// ---- sync の reusable ----

test("sync：完了か中止のチームにいて、進行中のチームにいない、止まっているセッションを reusable に出す", () => {
  const root = setup({ ...LEAD, workers: [worker("WA01", { ref: "a1", sessionId: "s1" })] });
  const add = (id, status, workers, leader = ["x", "x1", ""]) => {
    mkdirSync(join(root, "plan", ".dispatch", id));
    writeFileSync(join(root, "plan", ".dispatch", id, "team.json"), JSON.stringify({ version: 1, teamId: id, status, leader: leader[0], leaderRef: leader[1], leaderSessionId: leader[2], workers, tasks: [] }));
  };
  add("done1", "done", [worker("WB01", { ref: "f1", sessionId: "s7" }), worker("WB02", { ref: "g1", sessionId: "s8" }), worker("WB03", { ref: "h1", sessionId: "s9" })], ["前のリーダー", "p1", "s6"]);
  add("stop1", "stopped", [worker("WC01", { ref: "g1", sessionId: "s8" })]);
  add("act1", "active", [worker("WD01", { ref: "g1", sessionId: "s8" })]);
  const rows = [["WA01 [a1]"], ["WB01 [f1]"], ["WB02 [g1]"], ["WB03 [h1]", "busy"], ["前のリーダー [p1]"], ["tab [t1]"]];
  const r = sync(root, agents("leader [l1]", rows), [["leader", "lead"], ["WA01", "s1"], ["WB01", "s7"], ["WB02", "s8"], ["WB03", "s9"], ["前のリーダー", "s6"], ["tab", "s5"]]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json.candidates.map((c) => c.worker), ["WA02"]);
  assert.deepEqual(r.json.reusable, [
    { worker: "WA03", session: "WB01", ref: "f1", team: "done1" },
    { worker: "WA04", session: "前のリーダー", ref: "p1", team: "done1" },
  ]);
  // 上限が100以上のチームでは、candidates と reusable のワーカーIDを3桁にする。既にある WA01 は書き換えない。
  const path = join(root, "plan", ".dispatch", TEAM_ID, "team.json");
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), maxAgents: 100 }));
  const wide = sync(root, agents("leader [l1]", rows), [["leader", "lead"], ["WA01", "s1"], ["WB01", "s7"], ["WB02", "s8"], ["WB03", "s9"], ["前のリーダー", "s6"], ["tab", "s5"]]);
  assert.equal(wide.status, 0, wide.stderr);
  assert.deepEqual([wide.json.candidates.map((c) => c.worker), wide.json.reusable.map((c) => c.worker)], [["WA002"], ["WA003", "WA004"]]);
  assert.deepEqual(team(root).workers.map((w) => w.id), ["WA01"]);
  clean(root);
});

// ---- ワーカーの選択（assign <タスクID>、new --assign auto） ----

test("assign <タスクID>：割り当てられるワーカーのうち、関係するタスクを終えた同じセッションを選び、理由と、作業中で点数の高いワーカーを出す", () => {
  const root = setup(
    {
      workers: [
        worker("WA01", { sessionId: "s1" }),
        worker("WA02", { sessionId: "s2" }),
        worker("WA03", { sessionId: "s3", status: "working", task: "T05" }),
        worker("WA04", { session: "copilot", sessionId: "" }),
      ],
      tasks: [
        task("T01", { status: "done", worker: "WA01", sessionId: "s1" }),
        task("T02", { status: "done", worker: "WA02", sessionId: "s2" }),
        task("T03", { status: "done", worker: "WA03", sessionId: "s3" }),
        task("T04", { dependsOn: ["T03"] }),
        task("T05", { status: "assigned", worker: "WA03", sessionId: "s3" }),
      ],
    },
    { T01: taskMd("T01", { edit: ["`src/b.mjs`"], changed: ["`src/b.mjs`"] }), T02: taskMd("T02", { edit: ["`src/a.mjs`"], changed: ["`src/a.mjs`"] }), T03: taskMd("T03", { edit: ["`src/c.mjs`"], changed: ["`src/c.mjs`"] }), T04: taskMd("T04") },
  );
  const r = up(root, "assign", "T04");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.worker, "WA02");
  assert.deepEqual(r.json.chosen, { worker: "WA02", score: 2, reason: "WA02：T02（ファイルが重なるタスク）を終えた同じセッション。圧縮は確かめていない" });
  assert.deepEqual(r.json.busyBetter, [{ worker: "WA03", score: 4, reason: "WA03：T03（先に終わる必要があるタスク）を終えた同じセッション。圧縮は確かめていない" }]);
  assert.deepEqual(r.message, [`plan-dispatch ${TEAM_ID} assign T04`, join(tasksDir(root), "T04.md").replace(/\\/gu, "/")]);
  const t4 = team(root).tasks[3];
  assert.deepEqual([t4.status, t4.worker, t4.sessionId, t4.assignedAt], ["assigned", "WA02", "s2", r.json.sentAt]);
  clean(root);
});

test("assign <タスクID>：割り当てられるワーカーがいなければ、ワーカーごとの理由を出して終了コード2で、何も書かない。Copilot は選ばない", () => {
  const root = setup({
    workers: [worker("WA01", { lastRequest: { kind: "assign", task: "T09", answered: false } }), worker("WA02", { session: "copilot" })],
    tasks: [task("T01")],
  });
  const before = readFileSync(join(root, "plan", ".dispatch", TEAM_ID, "team.json"), "utf8");
  const r = up(root, "assign", "T01");
  assert.equal(r.status, 2);
  assert.match(r.stderr, /WA01：.*報告を、まだ処理していない/u);
  assert.match(r.stderr, /WA02：Copilotのワーカーは自動では選ばない/u);
  assert.equal(readFileSync(join(root, "plan", ".dispatch", TEAM_ID, "team.json"), "utf8"), before);
  clean(root);
});

test("assign <タスクID> <ワーカーID>：指定したワーカーに割り当て、セッションのIDと日時を記録する。Copilot は sessionId を空にし、resend は書き直す", () => {
  const root = setup({ workers: [worker("WA01", { sessionId: "s1" }), worker("WA02", { session: "copilot", sessionId: "" })], tasks: [task("T01"), task("T02")] });
  const a = up(root, "assign", "T01", "WA01");
  assert.equal(a.status, 0, a.stderr);
  assert.equal(a.json.chosen, undefined, "指定したときは選ばない");
  assert.deepEqual([team(root).tasks[0].sessionId, team(root).tasks[0].assignedAt], ["s1", a.json.sentAt]);
  assert.equal(up(root, "assign", "T02", "WA02").status, 0);
  assert.equal(team(root).tasks[1].sessionId, "");
  // 参加し直したセッション（sessionId が変わった）に送り直すと、タスクの sessionId も書き直す。
  const json = team(root);
  json.workers[0].sessionId = "s1b";
  writeFileSync(join(root, "plan", ".dispatch", TEAM_ID, "team.json"), JSON.stringify(json));
  const re = up(root, "resend", "WA01");
  assert.equal(re.status, 0, re.stderr);
  assert.deepEqual([team(root).tasks[0].sessionId, team(root).tasks[0].assignedAt], ["s1b", re.json.sentAt]);
  clean(root);
});

test("new --assign auto：作ったタスクを、関係するタスクを終えたワーカーに割り当て、理由を出す", () => {
  const root = setup(
    { workers: [worker("WA01", { sessionId: "s1" }), worker("WA02", { sessionId: "s2" })], tasks: [task("T01", { status: "done", worker: "WA02", sessionId: "s2" })] },
    { T01: taskMd("T01", { changed: ["`src/a.mjs`"] }) },
  );
  const r = newTask(root, ["--assign", "auto"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([r.json.task, r.json.worker, r.json.chosen.worker, r.json.chosen.score], ["T02", "WA02", "WA02", 2]);
  assert.equal(r.message[0], `plan-dispatch ${TEAM_ID} assign T02`);
  assert.equal(team(root).tasks[1].sessionId, "s2");
  clean(root);
});

// ---- delegate ----

const delegate = (root, extra = [], { cwd } = {}) => {
  const r = spawnSync(process.execPath, [SCRIPT, root, TEAM_ID, "delegate", ...extra], { encoding: "utf8", cwd, env: { ...process.env, CLAUDE_CONFIG_DIR: NO_CONFIG } });
  const lines = r.stdout.split("\n").filter(Boolean);
  return { ...r, json: r.status === 0 ? JSON.parse(lines[0]) : null, message: lines.slice(1) };
};

test("delegate：同じ引数なら同じタスクを作り、plan-review は Plan と履歴のディレクトリを編集してよいファイルにする", () => {
  const made = [];
  for (let i = 0; i < 2; i++) {
    const root = setup({ workers: [worker("WA01")] });
    const r = delegate(root, ["--skill", "/ngram:plan-review", "--args", "plan/20261205_x.md codex", "--goal", "planned"]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual([r.json.op, r.json.task, r.json.worker, r.json.goal], ["delegate", "T01", "WA01", "planned"]);
    assert.equal(r.message[0], `plan-dispatch ${TEAM_ID} assign T01`);
    const t = T(root, "T01");
    assert.deepEqual([t.title, t.problem, t.approach], ["plan-review：20261…", "リーダーのタブで/ngram:plan-reviewが呼ばれた", "ワーカーで/ngram:plan-reviewを実行する"]);
    const md = readFileSync(r.json.file, "utf8");
    assert.match(md, /## スキルの呼び出し\n\n```text\n\/ngram:plan-review plan\/20261205_x\.md codex\n```/u);
    assert.match(md, /## 編集してよいファイル\n\n- `plan\/20261205_x\.md`\n- `plan\/\.reviews\/20261205_x\/`\n/u);
    made.push(md);
    clean(root);
  }
  assert.equal(made[0], made[1]);
});

test("delegate：表に無いスキルは編集してよいファイルを書かずに notice で知らせ、引数が無くても作る", () => {
  const root = setup({ workers: [worker("WA01")] });
  const r = delegate(root, ["--skill", "code-review"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.goal, "merged");
  assert.match(r.json.notice, /code-reviewの編集してよいファイルは決めていない/u);
  assert.equal(T(root, "T01").title, "code-review");
  const md = readFileSync(r.json.file, "utf8");
  assert.match(md, /```text\n\/code-review\n```/u);
  assert.match(md, /## 編集してよいファイル\n\nこのスキルの編集するファイルは/u);
  clean(root);
});

test("delegate：委任しないスキルは、呼び出し名の形によらず終了コード2で、何も作らない", () => {
  for (const skill of ["/ngram:git-commit", "git-commit:git-commit", "git-commit", "plan-dispatch", "anthropic-skills:plan-dispatch", "/ship", "loop"]) {
    const root = setup({ workers: [worker("WA01")] });
    const r = delegate(root, ["--skill", skill]);
    assert.equal(r.status, 2, skill);
    assert.match(r.stderr, /委任しない/u);
    assert.deepEqual(readdirSync(tasksDir(root)), []);
    assert.deepEqual(team(root).tasks, []);
    clean(root);
  }
});

test("delegate：作業ディレクトリから見た相対パスの引数を、ルートからのパスに直す", () => {
  const root = setup({ workers: [worker("WA01")] });
  mkdirSync(join(root, "plan"), { recursive: true });
  writeFileSync(join(root, "plan", "20261205_x.md"), "# x\n");
  const r = delegate(root, ["--skill", "ngram:plan-review", "--args", "\"20261205_x.md\" --x", "--goal", "planned"], { cwd: join(root, "plan") });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.json.notice, /ルートからのパスに直した/u);
  const md = readFileSync(r.json.file, "utf8");
  assert.match(md, /\n\/ngram:plan-review "plan\/20261205_x\.md" --x\n/u);
  assert.match(md, /- `plan\/20261205_x\.md`/u);
  clean(root);
});

test("delegate：Copilotのワーカーには割り当てず、assign でも止める。選べるワーカーがいなければ未割り当てで作り、waiting に理由を出す", () => {
  const root = setup({ workers: [worker("WA01", { session: "copilot" })] });
  const no = delegate(root, ["--skill", "simplify", "--assign", "WA01"]);
  assert.equal(no.status, 2);
  assert.match(no.stderr, /Copilotのワーカー/u);
  assert.deepEqual(readdirSync(tasksDir(root)), []);
  const r = delegate(root, ["--skill", "simplify"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.worker, "");
  assert.match(r.json.waiting, /Copilotのワーカーは自動では選ばない/u);
  assert.deepEqual(r.message, []);
  assert.equal(T(root, "T01").status, "pending");
  const a = up(root, "assign", "T01", "WA01");
  assert.equal(a.status, 2);
  assert.match(a.stderr, /スキルの呼び出しのタスク/u);
  clean(root);
});

test("delegate：--skill が無いか、--args が複数行なら終了コード1か2で止める", () => {
  const root = setup({ workers: [worker("WA01")] });
  assert.equal(delegate(root, []).status, 1);
  assert.equal(delegate(root, ["--skill", "simplify", "--assign", "auto"]).status, 1);
  assert.equal(delegate(root, ["--skill", "simplify", "--args", "a\nb"]).status, 2);
  assert.deepEqual(team(root).tasks, []);
  clean(root);
});
