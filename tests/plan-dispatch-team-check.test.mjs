// plan-dispatch/scripts/team_check.mjs の動作確認。node --test tests/*.test.mjs で実行する。
// 一時的なディレクトリに、ルート（plan/.dispatch/<チームID>/team.json と tasks/）を作り、スクリプトを子プロセスで動かす。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "plan-dispatch", "scripts", "team_check.mjs");
const TEAM_ID = "202611290003";

const EMPTY_RESULT = "## 結果\n\n（ワーカーが、完了か進められないときに書く）\n\n### 要約\n\n### 変えたファイル\n\n- （ワーカーが、変えたファイルを1行に1つずつ書く）\n";
const DONE_RESULT = "## 結果\n\n### 要約\n\n雛形を直した。\n\n### 変えたファイル\n\n- a.md\n";
const taskMd = (id, result = EMPTY_RESULT) => `# ${id}：題名\n\n## 目的\n\n- 問題：x\n\n${result}`;

// チームを作る。files はタスクIDから、結果の節（文字列）か、{ result, mtime }（更新日時をずらすとき）への対応。
function setup(team, files = {}) {
  const root = mkdtempSync(join(tmpdir(), "plan-dispatch-team-check-"));
  const dir = join(root, "plan", ".dispatch", TEAM_ID);
  mkdirSync(join(dir, "tasks"), { recursive: true });
  writeFileSync(join(dir, "team.json"), JSON.stringify({ version: 1, teamId: TEAM_ID, status: "active", ...team }));
  for (const [id, spec] of Object.entries(files)) {
    const { result, mtime } = typeof spec === "string" ? { result: spec } : spec;
    const path = join(dir, "tasks", `${id}.md`);
    writeFileSync(path, taskMd(id, result));
    if (mtime !== undefined) utimesSync(path, mtime, mtime);
  }
  return root;
}

const run = (root, ...extra) => {
  const r = spawnSync(process.execPath, [SCRIPT, root, TEAM_ID, ...extra], { encoding: "utf8", env: { ...process.env, ...(extra.env ?? {}) } });
  return { ...r, lines: r.status === 0 ? r.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l)) : null };
};
const runGh = (root, ghScript) =>
  (() => {
    const r = spawnSync(process.execPath, [SCRIPT, root, TEAM_ID, "--gh"], { encoding: "utf8", env: { ...process.env, PLAN_DISPATCH_GH: ghScript } });
    return { ...r, lines: r.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l)) };
  })();
const kinds = (lines) => lines.map((l) => `${l.kind}:${l.task ?? "-"}:${l.worker ?? "-"}`).sort();

const HOUR = 3600 * 1000;
const iso = (ms) => new Date(ms).toISOString();
// 作業中の正常なワーカーとタスク（担当中のタスクが1つ、報告待ち、結果の節はまだ無い）。
const working = (sentAt = iso(Date.now() - HOUR)) => ({
  workers: [{ id: "WA01", session: "WA01", status: "working", task: "T01", lastRequest: { kind: "assign", task: "T01", answered: false, sentAt } }],
  tasks: [{ id: "T01", title: "t", status: "assigned", worker: "WA01", dependsOn: [], delivery: "planned", goal: "merged" }],
});

test("ずれの無いチームでは何も出力せずに0で終わる。雛形のままの結果の節は、書かれていないとみなす", () => {
  const root = setup(working(), { T01: EMPTY_RESULT });
  const r = run(root);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "");
  rmSync(root, { recursive: true, force: true });
});

test("unprocessed-result：依頼のあとに結果の節が書かれていて、報告を処理していない", () => {
  const root = setup(working(iso(Date.now() - HOUR)), { T01: DONE_RESULT });
  const r = run(root);
  assert.deepEqual(kinds(r.lines), ["unprocessed-result:T01:WA01"]);
  assert.match(r.lines[0].detail, /要約の1行目: 雛形を直した。/u);
  rmSync(root, { recursive: true, force: true });
});

test("依頼より前に書かれた結果の節（前の依頼のもの）は、ずれとみなさない", () => {
  const root = setup(working(iso(Date.now())), { T01: { result: DONE_RESULT, mtime: new Date(Date.now() - 2 * HOUR) } });
  assert.deepEqual(run(root).lines, []);
  rmSync(root, { recursive: true, force: true });
});

test("sentAt が無い、今より先、読めないときは、要約の有無だけで判定して detail に書く", () => {
  for (const [sentAt, why] of [[undefined, /sentAt が無い/u], [iso(Date.now() + 24 * HOUR), /が無効/u], ["きのう", /が無効/u]]) {
    const team = working();
    team.workers[0].lastRequest.sentAt = sentAt;
    const root = setup(team, { T01: { result: DONE_RESULT, mtime: new Date(Date.now() - 48 * HOUR) } });
    const r = run(root);
    assert.deepEqual(kinds(r.lines), ["unprocessed-result:T01:WA01"], String(sentAt));
    assert.match(r.lines[0].detail, why);
    rmSync(root, { recursive: true, force: true });
  }
});

test("blocked のタスクと、closed のタスクは、unprocessed-result にしない", () => {
  const blocked = working();
  blocked.tasks[0].status = "blocked";
  blocked.workers[0].lastRequest.answered = true;
  let root = setup(blocked, { T01: DONE_RESULT });
  assert.deepEqual(run(root).lines, []);
  rmSync(root, { recursive: true, force: true });

  const closed = working();
  closed.tasks[0].closed = true;
  closed.workers[0] = { ...closed.workers[0], status: "idle", task: "", lastRequest: { ...closed.workers[0].lastRequest, answered: true } };
  root = setup(closed, { T01: DONE_RESULT });
  assert.deepEqual(run(root).lines, []);
  rmSync(root, { recursive: true, force: true });
});

test("unchecked-done：done を記録したまま、delivery が planned（goal が planned のタスクと closed は除く）", () => {
  const team = {
    workers: [{ id: "WA01", status: "idle", task: "", lastRequest: { kind: "assign", task: "T01", answered: true } }],
    tasks: [
      { id: "T01", status: "done", worker: "WA01", delivery: "planned", goal: "merged" },
      { id: "T02", status: "done", worker: "WA01", delivery: "planned" },
      { id: "T03", status: "done", worker: "WA01", delivery: "planned", goal: "planned" },
      { id: "T04", status: "done", worker: "WA01", delivery: "planned", goal: "implemented", closed: true },
      { id: "T05", status: "done", worker: "WA01", delivery: "implemented", goal: "merged" },
    ],
  };
  const root = setup(team);
  assert.deepEqual(kinds(run(root).lines), ["unchecked-done:T01:WA01", "unchecked-done:T02:WA01"]);
  rmSync(root, { recursive: true, force: true });
});

test("前のタスクの done を処理しないまま、同じワーカーに次のタスクを割り当てた（worker-mismatch と worker-overlap）", () => {
  const team = {
    workers: [{ id: "WA01", status: "working", task: "T02", lastRequest: { kind: "assign", task: "T02", answered: false, sentAt: iso(Date.now()) } }],
    tasks: [
      { id: "T01", status: "assigned", worker: "WA01" },
      { id: "T02", status: "assigned", worker: "WA01" },
    ],
  };
  const root = setup(team, { T01: { result: DONE_RESULT, mtime: new Date(Date.now() - HOUR) }, T02: EMPTY_RESULT });
  const r = run(root);
  assert.deepEqual(kinds(r.lines), ["worker-mismatch:T01:WA01", "worker-overlap:T01:WA01"], "今作業している T02 には出さない");
  for (const l of r.lines) assert.match(l.detail, /結果の節あり/u);
  rmSync(root, { recursive: true, force: true });
});

test("worker-gone は、Copilot のワーカーには出さない。担当のワーカーが team.json に無ければ worker-mismatch", () => {
  const team = {
    workers: [
      { id: "WA01", session: "WA01", status: "gone", task: "T01", lastRequest: { kind: "assign", task: "T01", answered: false } },
      { id: "WA03", session: "copilot", status: "gone", task: "T02", lastRequest: { kind: "assign", task: "T02", answered: false } },
    ],
    tasks: [
      { id: "T01", status: "assigned", worker: "WA01" },
      { id: "T02", status: "assigned", worker: "WA03" },
      { id: "T03", status: "assigned", worker: "WA09" },
    ],
  };
  const root = setup(team, { T01: EMPTY_RESULT, T02: EMPTY_RESULT, T03: EMPTY_RESULT });
  const r = run(root);
  assert.deepEqual(kinds(r.lines), ["worker-gone:T01:WA01", "worker-mismatch:T03:WA09"]);
  rmSync(root, { recursive: true, force: true });
});

test("chain-unclosed：一連のタスクにマージ済みのタスクがあり、終わっていないタスクが無いのに、閉じていないタスクごとに出す", () => {
  const team = {
    workers: [],
    tasks: [
      // T01 の一連のタスク：T03 がマージ済みで、T01 と T02 が閉じていない。T04 は保留で閉じた（終わったとみなす）。
      { id: "T01", status: "done", worker: "WA01", delivery: "planned", goal: "planned", chain: "T01" },
      { id: "T02", status: "done", worker: "WA02", delivery: "implemented", goal: "implemented", chain: "T01", dependsOn: ["T01"] },
      { id: "T03", status: "done", worker: "WA01", delivery: "merged", goal: "merged", chain: "T01", dependsOn: ["T02"] },
      { id: "T04", status: "pending", worker: "", goal: "planned", closed: true, chain: "T01" },
      // T05 の一連のタスク：T07 が終わっていないので出さない。
      { id: "T05", status: "done", delivery: "planned", goal: "planned", chain: "T05" },
      { id: "T06", status: "done", delivery: "merged", goal: "merged", chain: "T05", dependsOn: ["T05"] },
      { id: "T07", status: "pending", goal: "planned", chain: "T05", dependsOn: ["T06"] },
      // T08 の一連のタスク：マージ済みのタスクが無いので出さない。閉じ済みのタスクも出さない。
      { id: "T08", status: "done", delivery: "planned", goal: "planned", chain: "T08" },
      { id: "T09", status: "done", delivery: "committed", goal: "merged", chain: "T08", dependsOn: ["T08"] },
    ],
  };
  const root = setup(team);
  const r = run(root);
  assert.deepEqual(kinds(r.lines), ["chain-unclosed:T01:WA01", "chain-unclosed:T02:WA02"]);
  assert.match(r.lines[0].detail, /同じ一連のタスク（T01）のT03がマージ済み/u);
  rmSync(root, { recursive: true, force: true });
});

test("idle-busy：working なのに task が無いか、そのタスクが担当中でない", () => {
  const team = {
    workers: [
      { id: "WA01", status: "working", task: "", lastRequest: {} },
      { id: "WA02", status: "working", task: "T01", lastRequest: {} },
    ],
    tasks: [{ id: "T01", status: "done", worker: "WA02", delivery: "implemented" }],
  };
  const root = setup(team);
  assert.deepEqual(kinds(run(root).lines), ["idle-busy:-:WA01", "idle-busy:T01:WA02"]);
  rmSync(root, { recursive: true, force: true });
});

test("unreadable：担当中のタスクのファイルが無い", () => {
  const root = setup(working());
  assert.deepEqual(kinds(run(root).lines), ["unreadable:T01:WA01"]);
  rmSync(root, { recursive: true, force: true });
});

test("--gh：すべて MERGED なら pr-merged、CLOSED があれば pr-closed、gh を使えなければ gh-unavailable だけを出す", () => {
  const team = {
    workers: [],
    tasks: [
      { id: "T01", status: "done", delivery: "committed", prs: [40, 41] },
      { id: "T02", status: "done", delivery: "committed", prs: [42] },
      { id: "T03", status: "done", delivery: "committed", prs: [43] },
      { id: "T04", status: "done", delivery: "merged", prs: [44] },
    ],
  };
  const root = setup(team);
  const gh = join(root, "fake-gh.mjs");
  writeFileSync(
    gh,
    'const n = Number(process.argv[4]); const s = { 40: "MERGED", 41: "MERGED", 42: "CLOSED", 43: "OPEN" }[n];\n' +
      'if (!s) process.exit(1); console.log(JSON.stringify({ state: s }));\n',
  );
  let r = runGh(root, gh);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(kinds(r.lines), ["pr-closed:T02:-", "pr-merged:T01:-"]);
  assert.match(r.lines.find((l) => l.kind === "pr-closed").detail, /unmerged <PRの番号>（Doneにするなら --close）/u);

  writeFileSync(gh, "process.exit(1);\n");
  r = runGh(root, gh);
  assert.deepEqual(kinds(r.lines), ["gh-unavailable:-:-"]);
  // --gh が無ければ、PR は確かめない。
  assert.deepEqual(run(root).lines, []);
  rmSync(root, { recursive: true, force: true });
});

test("unrecorded-report：reports/ に残っている報告のファイルごとに出す。done/ と名前の形に合わないファイルは数えない", () => {
  const team = working();
  team.workers.push({ id: "WA02", session: "WA02", status: "invited", task: "", lastRequest: { kind: "invite", answered: false } });
  const root = setup(team, { T01: EMPTY_RESULT });
  const reports = join(root, "plan", ".dispatch", TEAM_ID, "reports");
  mkdirSync(join(reports, "done"), { recursive: true });
  writeFileSync(join(reports, "20261207T135735123Z-T01-done.json"), JSON.stringify({ kind: "done", target: "T01", word: "雛形を直した", from: "WA01" }));
  writeFileSync(join(reports, "20261207T135800000Z-WA02-join.json"), "{書きかけ");
  writeFileSync(join(reports, "done", "20261207T120000000Z-T01-blocked.json"), "{}");
  writeFileSync(join(reports, "memo.txt"), "x");
  const r = run(root);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(kinds(r.lines), ["unrecorded-report:-:WA02", "unrecorded-report:T01:WA01"]);
  const done = r.lines.find((l) => l.task === "T01");
  assert.match(done.detail, /reports\/20261207T135735123Z-T01-done\.json（done、一言「雛形を直した」、送り主 WA01）/u);
  // 読めないファイルも、ファイル名から分かることで出す。
  assert.match(r.lines.find((l) => l.worker === "WA02").detail, /（join）/u);
  rmSync(root, { recursive: true, force: true });
});

test("open-ask：答えを待っている事項ごとに出す。答え済みと保留の事項、asks の無い team.json では出さない", () => {
  const team = working();
  team.asks = [
    { id: "Q01", task: "T01", text: "保留の置き場所", askedAt: "2026-12-07T10:00:00.000Z", answer: "", answeredAt: "" },
    { id: "Q02", task: "", text: "既定を有効にするか", askedAt: "2026-12-07T10:00:00.000Z" },
    { id: "Q03", task: "T01", text: "答え済み", answer: "A にする", answeredAt: "2026-12-07T11:00:00.000Z" },
    { id: "Q04", task: "T01", text: "保留にした", answer: "", heldAs: "H01" },
  ];
  let root = setup(team, { T01: EMPTY_RESULT });
  const r = run(root);
  assert.deepEqual(kinds(r.lines), ["open-ask:-:-", "open-ask:T01:WA01"]);
  assert.match(r.lines.find((l) => l.task === "T01").detail, /^Q01：保留の置き場所（2026-12-07T10:00:00\.000Zに尋ねた）$/u);
  rmSync(root, { recursive: true, force: true });

  // asks が無い今までの team.json は、事項が無いものとして読む。
  root = setup(working(), { T01: EMPTY_RESULT });
  assert.deepEqual(run(root).lines, []);
  rmSync(root, { recursive: true, force: true });
});

test("引数が誤っているか、team.json が読めなければ、1で終わる", () => {
  for (const args of [[], ["only-root"], ["a", "b", "--other"]]) {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
    assert.equal(r.status, 1, args.join(" "));
    assert.match(r.stderr, /使い方: node team_check\.mjs/u);
  }
  const r = spawnSync(process.execPath, [SCRIPT, mkdtempSync(join(tmpdir(), "plan-dispatch-team-check-")), TEAM_ID], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /team\.json を読めない/u);
});

test("chain-missing：作業を終えたPlanのタスクと同じPlanのファイルを編集するのに、同じ一連のタスクでないタスクごとに出す", () => {
  const edit = (path) => `## 編集してよいファイル\n\n- \`${path}\`\n\n${EMPTY_RESULT}`;
  const team = {
    workers: [],
    tasks: [
      { id: "T01", status: "done", delivery: "planned", goal: "planned" },
      { id: "T02", status: "done", delivery: "planned", goal: "planned" },
      // 同じ一連のタスクなら出さない。
      { id: "T03", status: "done", delivery: "planned", goal: "planned", chain: "T03" },
      { id: "T04", status: "done", delivery: "planned", goal: "planned", chain: "T03", dependsOn: ["T03"] },
      // 閉じたタスクと、別のPlanのファイルと、Planでないファイルは出さない。
      { id: "T05", status: "done", delivery: "planned", goal: "planned", closed: true },
      { id: "T06", status: "pending", delivery: "planned", goal: "planned" },
      { id: "T07", status: "pending", delivery: "planned", goal: "merged" },
    ],
  };
  const root = setup(team, {
    T01: edit("plan/20261201_a.md"),
    T02: edit("plan/20261201_a.md"),
    T03: edit("plan/20261201_b.md"),
    T04: edit("plan/20261201_b.md"),
    T05: edit("plan/20261201_a.md"),
    T06: edit("plan/20261201_c.md"),
    T07: edit("src/a.mjs"),
  });
  const r = run(root);
  assert.deepEqual(kinds(r.lines), ["chain-missing:T02:-"]);
  assert.match(r.lines[0].detail, /作業を終えたPlanのタスク（T01）と同じPlanのファイルを編集するのに、一連のタスクになっていない。そのPlanの続きなら chain T01 T02 で結び付ける/u);
  rmSync(root, { recursive: true, force: true });
});

test("chain-depends-missing：一連のタスクの dependsOn に前のタスクが無く、作業を終えた前のタスクがあるときだけ出す", () => {
  const team = {
    workers: [],
    tasks: [
      { id: "T01", status: "done", delivery: "planned", goal: "planned", chain: "T01" },
      // 前のタスクが dependsOn に無い。
      { id: "T02", status: "done", worker: "WA01", delivery: "planned", goal: "planned", chain: "T01" },
      // 並行して進める実装：作業を終えた前のタスクのどれかが dependsOn にあれば出さない。
      { id: "T03", status: "pending", delivery: "planned", goal: "merged", chain: "T01", dependsOn: ["T01"] },
      // 前のタスクがどれも作業を終えていなければ出さない。
      { id: "T05", status: "assigned", worker: "WA02", delivery: "planned", goal: "planned", chain: "T05" },
      { id: "T06", status: "pending", delivery: "planned", goal: "merged", chain: "T05" },
      // 閉じたタスクは出さない。
      { id: "T07", status: "done", delivery: "planned", goal: "planned", chain: "T01", closed: true },
    ],
  };
  const root = setup(team);
  const r = run(root);
  assert.deepEqual(kinds(r.lines).filter((k) => k.startsWith("chain-depends")), ["chain-depends-missing:T02:WA01"]);
  assert.match(r.lines.find((l) => l.kind === "chain-depends-missing").detail, /chain T01 T02 で、作業を終えた前のタスクを書き足す/u);
  rmSync(root, { recursive: true, force: true });
});
