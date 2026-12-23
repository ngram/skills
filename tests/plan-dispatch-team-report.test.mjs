// plan-dispatch/scripts/team_report.mjs（ワーカー名付きの報告の一覧）の動作確認。node --test tests/*.test.mjs で実行する。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { pick } from "../plan-dispatch/scripts/team_report.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "plan-dispatch", "scripts", "team_report.mjs");

// 一時的なルートに、チームの team.json（teams はチームIDから中身への対応）と todo.json を置く。
function setup(teams, todo) {
  const root = mkdtempSync(join(tmpdir(), "plan-dispatch-team-report-"));
  for (const [id, team] of Object.entries(teams)) {
    mkdirSync(join(root, "plan", ".dispatch", id), { recursive: true });
    writeFileSync(join(root, "plan", ".dispatch", id, "team.json"), typeof team === "string" ? team : JSON.stringify(team));
  }
  mkdirSync(join(root, "plan", ".dispatch"), { recursive: true });
  if (todo !== undefined) writeFileSync(join(root, "plan", ".dispatch", "todo.json"), typeof todo === "string" ? todo : JSON.stringify(todo));
  return root;
}

const run = (root, ...args) => spawnSync(process.execPath, [SCRIPT, root, ...args], { encoding: "utf8" });

// 節の見出しと行の組（見出しの順のまま）。
function sections(stdout) {
  const out = [];
  for (const l of stdout.split("\n")) {
    if (l.startsWith("### ")) out.push([l.slice(4), []]);
    else if (l.startsWith("- ") && out.length > 0) out.at(-1)[1].push(l);
  }
  return out;
}

const TEAM = {
  version: 1,
  teamId: "T1",
  workers: [
    { id: "WA01", session: "WA01", status: "working", task: "T01" },
    { id: "WA02", session: "skills-35", status: "gone", task: "T02" },
    { id: "WA03", session: "copilot", status: "idle", task: "" },
    { id: "WA04", session: "WA04", status: "idle", task: "" },
    { id: "WA05", session: "copilot", status: "gone", task: "T05" },
  ],
  tasks: [
    { id: "T01", title: "作業中のタスク", status: "assigned", worker: "WA01", delivery: "planned", goal: "merged" },
    { id: "T02", title: "いなくなったワーカーのタスク", status: "assigned", worker: "WA02", delivery: "planned", goal: "merged" },
    { id: "T03", title: "進められないタスク", status: "blocked", worker: "WA09", note: "判断待ち", delivery: "planned", goal: "merged" },
    { id: "T05", title: "Copilotのタスク", status: "assigned", worker: "WA05", delivery: "planned", goal: "merged" },
    { id: "T06", title: "確認が後回し", status: "done", worker: "WA01", delivery: "planned", goal: "merged" },
    { id: "T07", title: "PRが残る", status: "done", worker: "WA04", delivery: "committed", goal: "merged", prs: [50, 51] },
    { id: "T08", title: "実装済み", status: "done", worker: "WA03", delivery: "implemented", goal: "merged" },
    { id: "T09", title: "最後の段階まで済んだ", status: "done", worker: "WA01", delivery: "implemented", goal: "implemented" },
    { id: "T10", title: "まだのタスク", status: "pending", worker: null, dependsOn: ["T01", "T09"], delivery: "planned", goal: "merged" },
    { id: "T11", title: "保留したタスク", status: "blocked", worker: "WA04", closed: true, note: "保留：あとで", delivery: "planned", goal: "merged" },
    { id: "T12", title: "Planだけ", status: "done", worker: "WA04", delivery: "planned", goal: "planned" },
  ],
  asks: [
    { id: "Q01", task: "T03", text: "どちらの案にするか", answer: "" },
    { id: "Q02", task: "", text: "名前を決めるか" },
    { id: "Q03", task: "T01", text: "答え済み", answer: "A案" },
    { id: "Q04", task: "T02", text: "保留した事項", heldAs: "TD02" },
  ],
};

const OTHER = {
  version: 1,
  teamId: "T0",
  workers: [{ id: "WB01", session: "WB01", status: "idle", task: "" }],
  tasks: [{ id: "T04", title: "前のチームのタスク", status: "blocked", worker: "WB01", closed: true }],
  asks: [],
};

const TODO = {
  version: 1,
  todos: [
    { id: "TD01", title: "今は割り当てない作業" },
    { id: "TD02", title: "保留した事項", from: "Q04", fromTeam: "T1" },
    { id: "TD03", title: "保留したタスク", from: "T11", fromTeam: "T1" },
    { id: "TD04", title: "前のチームの保留", from: "T04", fromTeam: "T0" },
    { id: "TD05", title: "元が読めない保留", from: "T99", fromTeam: "消えたチーム" },
  ],
  updatedAt: "",
};

test("節ごとに、決まりの形の行を、担当のワーカー名を付けて出す", () => {
  const root = setup({ T1: TEAM, T0: OTHER }, TODO);
  const r = run(root, "T1");
  assert.equal(r.status, 0, r.stderr);
  // Copilot のワーカーの行があるので、最初にワーカーIDとの対応を出す。
  assert.match(r.stdout, /^Copilot：WA03、WA05\n/u);
  assert.deepEqual(sections(r.stdout), [
    ["利用者の答え待ち", ["- Q01：どちらの案にするか — T03（WA09、記録に無いワーカー）", "- Q02：名前を決めるか"]],
    ["作業中", ["- T01（WA01）：作業中のタスク", "- T02（WA02、いなくなった）：いなくなったワーカーのタスク", "- T05（Copilot、要再接続）：Copilotのタスク"]],
    ["進められない", ["- T03（WA09、記録に無いワーカー）：進められないタスク — 判断待ち"]],
    ["結果の確認待ち", ["- T06（WA01）：確認が後回し"]],
    ["コミットかマージが残っている", ["- T07（WA04）：PRが残る — コミット済み、PR #50, #51", "- T08（Copilot）：実装済み — 実装済み"]],
    ["未割り当て", ["- T10（未割り当て）：まだのタスク — T01の完了待ち"]],
    ["空いているワーカー", ["- Copilot", "- WA04"]],
    [
      "ToDo",
      [
        "- TD01：今は割り当てない作業",
        "- TD02（保留、Q04、T02、WA02、いなくなった）：保留した事項",
        "- TD03（保留、T11、WA04）：保留したタスク",
        "- TD04（保留、T0のT04、WB01）：前のチームの保留",
        "- TD05（保留、消えたチームのT99）：元が読めない保留",
      ],
    ],
  ]);
  // 答え済みと保留の事項、closed のタスク（T11）、最後の段階まで済んだタスク（T09、T12）は出さない。
  assert.doesNotMatch(r.stdout, /Q03|^- Q04|T09（|T12（|^- T11/mu);
  rmSync(root, { recursive: true, force: true });
});

test("--asks は利用者の答え待ちの節だけを、--todos は ToDo の節だけを出す。両方なら2つ", () => {
  const root = setup({ T1: TEAM, T0: OTHER }, TODO);
  assert.deepEqual(sections(run(root, "T1", "--asks").stdout).map(([n]) => n), ["利用者の答え待ち"]);
  assert.deepEqual(sections(run(root, "T1", "--todos").stdout).map(([n]) => n), ["ToDo"]);
  assert.deepEqual(sections(run(root, "--asks", "T1", "--todos").stdout).map(([n]) => n), ["利用者の答え待ち", "ToDo"]);
  // --todos だけなら、Copilot の行が無いので、ワーカーIDとの対応を出さない。
  assert.doesNotMatch(run(root, "T1", "--todos").stdout, /^Copilot：/u);
  rmSync(root, { recursive: true, force: true });
});

test("行の無い節は出さず、行が1つも無ければ何も出さない", () => {
  const root = setup({ T1: { version: 1, workers: [{ id: "WA01", session: "WA01", status: "working", task: "T01" }], tasks: [] } });
  const r = run(root, "T1");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "");
  rmSync(root, { recursive: true, force: true });
});

test("delivery の無い今までの team.json では、実装状況の2つの節を出さない。asks が無くても読める", () => {
  const old = {
    version: 1,
    workers: [{ id: "WA01", session: "WA01", status: "working", task: "T01" }],
    tasks: [
      { id: "T01", title: "作業中", status: "assigned", worker: "WA01" },
      { id: "T02", title: "終わった", status: "done", worker: "WA01" },
    ],
  };
  const root = setup({ T1: old });
  assert.deepEqual(sections(run(root, "T1").stdout), [["作業中", ["- T01（WA01）：作業中"]]]);
  rmSync(root, { recursive: true, force: true });
});

test("todo.json が読めなければ、ToDo の節を出さずに知らせ、ほかの節は出す。無ければ ToDo の節を出さない", () => {
  const root = setup({ T1: TEAM, T0: OTHER }, "{");
  const r = run(root, "T1");
  assert.equal(r.status, 0);
  assert.match(r.stderr, /ToDo の節を出さない.*todo\.json を読めない/u);
  assert.ok(sections(r.stdout).some(([n]) => n === "作業中"));
  assert.ok(!sections(r.stdout).some(([n]) => n === "ToDo"));
  const none = setup({ T1: TEAM });
  assert.ok(!sections(run(none, "T1").stdout).some(([n]) => n === "ToDo"));
  rmSync(root, { recursive: true, force: true });
  rmSync(none, { recursive: true, force: true });
});

test("引数が誤っているか、team.json を読めなければ、終了コード1", () => {
  const root = setup({ T1: "{書きかけ" });
  assert.equal(run(root).status, 1);
  assert.equal(run(root, "T1", "--unknown").status, 1);
  const r = run(root, "T1");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /team\.json を読めない/u);
  rmSync(root, { recursive: true, force: true });
});

// ---- --tabs ----

// コードブロックの中の行の組（タブごと）。
const tabBlocks = (stdout) => [...stdout.matchAll(/```text\n([\s\S]*?)\n```/gu)].map((m) => m[1].split("\n"));
const TABS_TEAM = {
  version: 1,
  teamId: "T1",
  teamLetter: "A",
  leader: "boss",
  invokedAs: "/anthropic-skills:plan-dispatch",
  maxAgents: 5,
  workers: [
    { id: "WA01", status: "working", task: "T01" },
    { id: "WA02", status: "gone", session: "s2" },
    { id: "WA03", status: "idle" },
    { id: "WA04", status: "gone", session: "copilot" },
  ],
  tasks: [
    { id: "T01", status: "assigned", worker: "WA01" },
    { id: "T02", status: "pending", dependsOn: [] },
    { id: "T03", status: "pending", dependsOn: ["T01"] },
    { id: "T04", status: "pending" },
    { id: "T05", status: "pending", closed: true },
    { id: "T06", status: "pending" },
  ],
};

test("--tabs：数を省くと、すぐに始められるタスクから空いているワーカーを引いた数のコマンドを、gone のIDを使い直して出す", () => {
  const root = setup({ T1: TABS_TEAM });
  const r = run(root, "T1", "--tabs");
  assert.equal(r.status, 0, r.stderr);
  // すぐに始められるのは T02、T04、T06 の3つで、空いているワーカーが1人なので2つ。
  assert.deepEqual(tabBlocks(r.stdout), [
    ["/rename WA02", "/anthropic-skills:plan-dispatch join T1 WA02 boss"],
    ["/rename WA05", "/anthropic-skills:plan-dispatch join T1 WA05 boss"],
  ]);
  assert.match(r.stdout, /2回に分けて入力する/u);
  rmSync(root, { recursive: true, force: true });
});

test("--tabs：--except のIDを使わず、上限で切り詰め、0なら何も出さない", () => {
  const root = setup({ T1: TABS_TEAM, T2: { ...TABS_TEAM, teamId: "T2", maxAgents: 2 }, T3: { ...TABS_TEAM, teamId: "T3", invokedAs: "plan-dispatch", maxAgents: undefined } });
  const a = run(root, "T1", "--tabs", "2", "--except", "WA02,WA05");
  assert.deepEqual(tabBlocks(a.stdout).map((b) => b[0]), ["/rename WA06", "/rename WA07"]);
  // 上限は5から、gone でない2人を引いた3。
  const b = run(root, "T1", "--tabs", "9");
  assert.equal(tabBlocks(b.stdout).length, 3);
  assert.match(b.stderr, /上限（5）までの3に切り詰めた/u);
  const full = run(root, "T2", "--tabs", "1");
  assert.deepEqual([full.status, full.stdout], [0, ""]);
  assert.match(full.stderr, /上限（2）に達している/u);
  const zero = run(root, "T1", "--tabs", "0");
  assert.deepEqual([zero.status, zero.stdout, zero.stderr], [0, "", ""]);
  // 呼ばれた名前に / を補い、maxAgents が無ければ上限を10とする。
  assert.deepEqual(tabBlocks(run(root, "T3", "--tabs", "1").stdout), [["/rename WA02", "/plan-dispatch join T3 WA02 boss"]]);
  for (const args of [["--tabs", "x"], ["--tabs", "1", "--except"], ["--tabs", "--asks"]]) assert.equal(run(root, "T1", ...args).status, 1, args.join(" "));
  rmSync(root, { recursive: true, force: true });
});

test("--tabs：上限が100以上のチームでは、新しく振るワーカーIDを3桁にし、99以下では2桁のままにする", () => {
  const fresh = { ...TABS_TEAM, workers: [{ id: "WA01", status: "working", task: "T01" }] };
  const root = setup({ T99: { ...fresh, teamId: "T99", maxAgents: 99 }, T100: { ...fresh, teamId: "T100", maxAgents: 100 }, TG: { ...TABS_TEAM, teamId: "TG", maxAgents: 100 } });
  const ids = (teamId) => tabBlocks(run(root, teamId, "--tabs", "2").stdout).map((b) => b[0]);
  assert.deepEqual(ids("T99"), ["/rename WA02", "/rename WA03"]);
  assert.deepEqual(ids("T100"), ["/rename WA002", "/rename WA003"]);
  // いなくなったワーカーの2桁のIDは、書き換えずにそのまま使い直す。
  assert.deepEqual(ids("TG"), ["/rename WA02", "/rename WA005"]);
  rmSync(root, { recursive: true, force: true });
});

// ---- --pick ----

test("--pick：タスクごとにワーカーを点数の順に状態と理由と一緒に出し、タスクを省くと、すぐに始められるタスクの組み合わせを添える。何も書かない", () => {
  const team = {
    version: 1,
    teamId: "P1",
    teamLetter: "A",
    workers: [
      { id: "WA01", session: "WA01", sessionId: "s1", status: "idle" },
      { id: "WA02", session: "WA02", sessionId: "s2", status: "idle" },
      { id: "WA03", session: "WA03", sessionId: "s3", status: "working", task: "T09" },
      { id: "WA04", session: "copilot", status: "idle" },
      { id: "WA05", session: "WA05", status: "gone" },
    ],
    tasks: [
      { id: "T01", status: "done", sessionId: "s1", chain: "T01" },
      { id: "T02", status: "done", sessionId: "s2" },
      { id: "T03", title: "続き", status: "pending", chain: "T01", dependsOn: ["T02"] },
      { id: "T04", title: "別の作業", status: "pending", dependsOn: ["T02"] },
      { id: "T09", status: "assigned", worker: "WA03" },
    ],
  };
  const root = setup({ P1: team });
  const before = JSON.stringify(team);
  const text = pick(root, "P1", team, null, { compacts: () => [], sessions: [] });
  assert.match(text, /## T03：続き\n\n\| ワーカー \| 状態 \| 点数 \| 理由 \|\n\| --- \| --- \| --- \| --- \|\n\| WA02 \| 空き \| 4 \| WA02：T02（先に終わる必要があるタスク）を終えた同じセッション。その後の圧縮は無い \|\n\| WA01 \| 空き \| 3 \|/u);
  assert.match(text, /\| WA03 \| 担当中のタスク（T09）がある \| 0 \|/u);
  assert.match(text, /\| WA04 \| 空き \| - \| WA04：Copilotのワーカー（自動では選ばない） \|/u);
  assert.doesNotMatch(text, /WA05/u, "いなくなったワーカーは出さない");
  // T03 と T04 はどちらも WA02 が4点。T03 を WA02、T04 を残りの WA01 と結ぶ。
  assert.match(text, /## 組み合わせ\n\n- T03 → WA02（点数4）\n- T04 → WA01（点数0）/u);
  assert.equal(JSON.stringify(team), before);
  // タスクを指定すると、組み合わせを出さない。知らないタスクは例外。
  assert.doesNotMatch(pick(root, "P1", team, ["T04"], { compacts: () => [], sessions: [] }), /組み合わせ/u);
  assert.throws(() => pick(root, "P1", team, ["T99"], { compacts: () => [], sessions: [] }), /T99/u);
  // コマンドとして実行しても、引数の誤りは終了コード1。
  assert.equal(run(root, "P1", "--pick", "T99").status, 1);
  assert.equal(run(root, "P1", "--pick", "--asks").status, 1);
  rmSync(root, { recursive: true, force: true });
});
