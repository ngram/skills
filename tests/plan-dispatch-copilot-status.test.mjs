// plan-dispatch/scripts/copilot_status.mjs の動作確認。node --test tests/*.test.mjs で実行する。
// 一時的なディレクトリに、ルート（plan/.dispatch/copilot/outbox/）と、Copilot のセッションの記録（session-state/）を作る。
// 動いているプロセスには、このテストを実行している Node.js のプロセスIDを、動いていないプロセスには、使われていないプロセスIDを使う。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "plan-dispatch", "scripts", "copilot_status.mjs");
const DEAD_PID = 4194303;
const TEAM = "202611290003";
const WORKER = "WA03";
const instruction = (team = TEAM, worker = WORKER) =>
  `C:/repo/plan/.dispatch/copilot/worker.md を読み、その手順に従って、plan-dispatchのチーム${team}のワーカー${worker}として受信箱を処理してください。`;

function setup() {
  const base = mkdtempSync(join(tmpdir(), "plan-dispatch-copilot-status-"));
  const root = join(base, "repo");
  const stateDir = join(base, "session-state");
  mkdirSync(join(root, "plan", ".dispatch", "copilot", "outbox"), { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  return { base, root, stateDir };
}

// セッションの記録を1つ作る。events は、events.jsonl の行（オブジェクト）か、そのままの文字列（書きかけの行）。
function session(stateDir, id, { name = instruction(), createdAt = "2026-12-01T16:20:22.717Z", events = [], lockPid = null } = {}) {
  const dir = join(stateDir, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "workspace.yaml"),
    [`id: ${id}`, "client_name: vscode-agent-host", `name: ${name}`, "user_named: false", `created_at: ${createdAt}`, `updated_at: ${createdAt}`, ""].join("\n"),
  );
  const lines = events.map((e) => (typeof e === "string" ? e : JSON.stringify(e)));
  writeFileSync(join(dir, "events.jsonl"), lines.join("\n") + (lines.length > 0 ? "\n" : ""));
  if (lockPid !== null) {
    writeFileSync(join(dir, `inuse.${lockPid}.lock`), String(lockPid));
    writeFileSync(join(dir, `inuse.${lockPid}.hold`), "");
  }
  return dir;
}

const event = (type, data = {}) => ({ type, data, id: type, timestamp: "2026-12-01T16:23:57.000Z" });
const SHUTDOWN = [event("session.start"), event("user.message", { content: instruction() }), event("session.shutdown", { shutdownType: "routine" })];
const IDLE = [event("session.start"), event("user.message", { content: instruction() }), event("assistant.turn_end"), event("session.usage_checkpoint")];

const run = (root, stateDir, ...extra) => {
  const r = spawnSync(process.execPath, [SCRIPT, root, TEAM, WORKER, "--state-dir", stateDir, ...extra], { encoding: "utf8" });
  return { ...r, json: r.status === 0 ? JSON.parse(r.stdout) : null };
};

const mark = (root, record) => writeFileSync(join(root, "plan", ".dispatch", "copilot", "outbox", ".waiting.json"), JSON.stringify(record));

test("待機の印が新しく、プロセスが動いていれば running、印が無い、プロセスが動いていない、heartbeatAt が古ければ stopped", () => {
  const { base, root, stateDir } = setup();
  assert.deepEqual([run(root, stateDir).json.wait, run(root, stateDir).json.waitPid], ["stopped", null]);
  const now = new Date().toISOString();
  mark(root, { pid: process.pid, startedAt: now, heartbeatAt: now, limitSeconds: 900 });
  assert.deepEqual([run(root, stateDir).json.wait, run(root, stateDir).json.waitPid], ["running", process.pid]);
  mark(root, { pid: DEAD_PID, startedAt: now, heartbeatAt: now, limitSeconds: 900 });
  assert.equal(run(root, stateDir).json.wait, "stopped");
  // プロセスIDが、待機の終わったあとに別のプロセス（ここでは、このテストのプロセス）に使い回された場合。
  const old = new Date(Date.now() - 60000).toISOString();
  mark(root, { pid: process.pid, startedAt: old, heartbeatAt: old, limitSeconds: 900 });
  assert.equal(run(root, stateDir).json.wait, "stopped");
  mark(root, "壊れた印");
  writeFileSync(join(root, "plan", ".dispatch", "copilot", "outbox", ".waiting.json"), "{ 書きかけ");
  assert.equal(run(root, stateDir).json.wait, "stopped");
  rmSync(base, { recursive: true, force: true });
});

test("ロックのプロセスが動いていれば running（ターンを終えて止まっているセッションも含む）", () => {
  const { base, root, stateDir } = setup();
  session(stateDir, "aa1fc152-ff61-44ba-b532-539c84436e74", { events: IDLE, lockPid: process.pid });
  const out = run(root, stateDir).json;
  assert.equal(out.session, "running");
  assert.equal(out.copilotSession, "aa1fc152-ff61-44ba-b532-539c84436e74");
  assert.equal(out.name, instruction());
  assert.equal(out.sessions, 1);
  assert.equal(out.lastEvent, "session.usage_checkpoint");
  assert.equal(out.updatedAt, "2026-12-01T16:20:22.717Z");
  rmSync(base, { recursive: true, force: true });
});

test("ロックが無いか、そのプロセスが動いておらず、最後のイベントが session.shutdown なら shutdown。書きかけの最後の行は読まない", () => {
  const { base, root, stateDir } = setup();
  session(stateDir, "s1", { events: SHUTDOWN });
  assert.equal(run(root, stateDir).json.session, "shutdown");
  rmSync(join(stateDir, "s1"), { recursive: true, force: true });
  session(stateDir, "s1", { events: [...SHUTDOWN, '{"type":"session.res'], lockPid: DEAD_PID });
  const out = run(root, stateDir).json;
  assert.equal(out.session, "shutdown");
  assert.equal(out.lastEvent, "session.shutdown");
  rmSync(base, { recursive: true, force: true });
});

test("running にも shutdown にも当たらないか、記録が読めなければ unknown", () => {
  const { base, root, stateDir } = setup();
  session(stateDir, "s1", { events: IDLE, lockPid: DEAD_PID });
  assert.equal(run(root, stateDir).json.session, "unknown");
  rmSync(base, { recursive: true, force: true });
});

test("--session のディレクトリが無ければ missing、あればそのセッションだけを見る", () => {
  const { base, root, stateDir } = setup();
  session(stateDir, "older", { events: SHUTDOWN });
  session(stateDir, "newer", { events: IDLE, lockPid: process.pid, createdAt: "2026-12-02T00:00:00.000Z" });
  const missing = run(root, stateDir, "--session", "deleted-1").json;
  assert.deepEqual([missing.session, missing.copilotSession, missing.sessions], ["missing", "deleted-1", 0]);
  const pinned = run(root, stateDir, "--session", "older").json;
  assert.deepEqual([pinned.session, pinned.copilotSession], ["shutdown", "older"]);
  rmSync(base, { recursive: true, force: true });
});

test("--session が無ければ、名前か最初のメッセージで探し、複数あれば最も新しいものを選んで数を出す", () => {
  const { base, root, stateDir } = setup();
  session(stateDir, "old", { events: SHUTDOWN, createdAt: "2026-11-29T00:00:00.000Z" });
  // 利用者が名前を変えたセッション。最初のメッセージで見つける。
  session(stateDir, "renamed", { name: "WA03の作業", events: IDLE, lockPid: process.pid, createdAt: "2026-12-02T00:00:00.000Z" });
  // ほかのチーム、ほかのワーカー、IDの一部だけが合うもの、1行の指示でないものは数えない。
  session(stateDir, "other-team", { name: instruction("202611290003-2"), createdAt: "2026-12-03T00:00:00.000Z" });
  session(stateDir, "other-worker", { name: instruction(TEAM, "WA030"), createdAt: "2026-12-03T00:00:00.000Z" });
  session(stateDir, "chat", { name: "チーム202611290003のワーカーWA03について質問", createdAt: "2026-12-03T00:00:00.000Z" });
  session(stateDir, "empty", { name: "", createdAt: "2026-12-03T00:00:00.000Z" });
  const out = run(root, stateDir).json;
  assert.deepEqual([out.copilotSession, out.session, out.sessions], ["renamed", "running", 2]);
  rmSync(base, { recursive: true, force: true });
});

test("記録のディレクトリが無いか、合うセッションが無ければ unknown。引数が誤っていれば使い方を示して1で終わる", () => {
  const { base, root, stateDir } = setup();
  const none = run(root, join(base, "missing-dir")).json;
  assert.deepEqual([none.session, none.copilotSession, none.sessions], ["unknown", null, 0]);
  assert.equal(run(root, stateDir).json.session, "unknown");
  for (const args of [[], [root, TEAM], [root, TEAM, WORKER, "--session"], [root, TEAM, WORKER, "--session", "../x"], [root, TEAM, WORKER, "--other"]]) {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
    assert.equal(r.status, 1, `引数 ${args.join(" ")}`);
    assert.match(r.stderr, /使い方: node copilot_status\.mjs/u);
  }
  rmSync(base, { recursive: true, force: true });
});
