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

const run = (root, ...args) => {
  const r = spawnSync(process.execPath, [SCRIPT, root, ...args], { encoding: "utf8" });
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

test("done と blocked：対応方針と合わせて38文字を超える一言と、担当中でないタスクは、終了コード2", () => {
  const root = setup({ workers: [worker("WA01", { status: "working", task: "T01" })], tasks: [task("T01", { status: "assigned", worker: "WA01", approach: "あ".repeat(30) }), task("T02")] });
  const long = up(root, "done", "T01", "い".repeat(9));
  assert.equal(long.status, 2);
  assert.match(long.stderr, /8文字以内に縮めて/u);
  assert.equal(up(root, "blocked", "T01", "い".repeat(8)).status, 0);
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
  assert.deepEqual(c.json, { op: "chain", chain: "T01", tasks: ["T01", "T02", "T03", "T04"], closed: [], waiting: [] });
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
  assert.equal(run(root, "-", "todo", "add", "--title", "新しい", "--summary", "s").json.todo, "TD10");
  assert.equal(run(root, "-", "todo", "remove", "TD08", "--resume").status, 0);
  assert.equal(team(root).asks[0].heldAs, undefined);
  assert.deepEqual(todo(root).todos.map((t) => t.id), ["TD07", "TD10"]);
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
  assert.equal(up(root, "assign", "T01").status, 1);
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
