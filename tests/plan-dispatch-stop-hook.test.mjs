// plan-dispatch/scripts/stop_hook.mjs の動作確認。node --test tests/*.test.mjs で実行する。
// 一時的なディレクトリを、plan/.dispatch/ のあるルートに見立て、スクリプトを子プロセスで動かす。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "plan-dispatch", "scripts", "stop_hook.mjs");

// ルート、受信箱、Copilot のワーカーのいる進行中のチーム、ワーカーとして始めた会話を用意する。
function setup({ inbox = true, team = { status: "active", session: "copilot" }, transcript = "worker" } = {}) {
  const root = mkdtempSync(join(tmpdir(), "plan-dispatch-stop-hook-"));
  const copilot = join(root, "plan", ".dispatch", "copilot");
  if (inbox) mkdirSync(join(copilot, "inbox", "done"), { recursive: true });
  if (team !== null) {
    mkdirSync(join(root, "plan", ".dispatch", "202611290003"), { recursive: true });
    const record = { version: 1, status: team.status, workers: [{ id: "WA03", session: team.session }] };
    writeFileSync(join(root, "plan", ".dispatch", "202611290003", "team.json"), JSON.stringify(record));
  }
  const transcriptPath = join(root, "transcript.jsonl");
  if (transcript === "worker") {
    // 会話のファイルでは、Windows のパスの「\」が「\\」と書かれる。
    const line = `${copilot.replace(/\\/gu, "\\\\")}\\\\worker.md を読み、その手順に従って…`;
    writeFileSync(transcriptPath, `${JSON.stringify({ type: "user", text: line })}\n`);
  } else if (transcript === "other") {
    writeFileSync(transcriptPath, `${JSON.stringify({ type: "user", text: "READMEを直して" })}\n`);
  }
  const input = JSON.stringify({ sessionId: "s1", cwd: root, transcriptPath, stopReason: "end_turn", stop_hook_active: false });
  return { root, inbox: join(copilot, "inbox"), input };
}

const run = (input, seconds = "6") => spawnSync(process.execPath, [SCRIPT, seconds], { input, encoding: "utf8" });

function start(input, seconds) {
  const child = spawn(process.execPath, [SCRIPT, seconds], { stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stdin.end(input);
  return new Promise((r) => child.on("close", (status) => r({ status, stdout })));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const message = (inbox, name = "20261129T010203000Z-assign-T01.md") => writeFileSync(join(inbox, name), "plan-dispatch t assign T01\n");

test("受信箱にメッセージがあれば、待たずに block を出し、受信箱のファイルは動かさない", () => {
  const { root, inbox, input } = setup();
  message(inbox);
  const r = run(input);
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, "block");
  assert.match(out.reason, /plan\/\.dispatch\/copilot\/worker\.md の手順の「始めるとき」から、受信箱を処理してください/u);
  assert.ok(existsSync(join(inbox, "20261129T010203000Z-assign-T01.md")), "受信箱のファイルを動かしている");
  rmSync(root, { recursive: true, force: true });
});

test("待っている間に届いたメッセージを見つけて block を出す", async () => {
  const { root, inbox, input } = setup();
  const done = start(input, "20");
  await sleep(1000);
  message(inbox);
  const r = await done;
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout).decision, "block");
  rmSync(root, { recursive: true, force: true });
});

test("上限（秒数から5秒を引いた時間）までに届かなければ、何も出力せずに終える。.tmp と done/ の下は数えない", () => {
  const { root, inbox, input } = setup();
  writeFileSync(join(inbox, "20261129T010203000Z-assign-T01.md.tmp"), "");
  writeFileSync(join(inbox, "done", "20261129T000000000Z-assign-T01.md"), "");
  const startedAt = Date.now();
  const r = run(input, "6");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  assert.ok(Date.now() - startedAt >= 1000, "上限まで待つ");
  rmSync(root, { recursive: true, force: true });
});

for (const [name, options] of [
  ["受信箱が無い", { inbox: false }],
  ["チームが無い", { team: null }],
  ["Copilot のワーカーのいるチームが完了している", { team: { status: "done", session: "copilot" } }],
  ["進行中のチームに Copilot のワーカーがいない", { team: { status: "active", session: "WA01" } }],
  ["会話に worker.md の指示が無い（ワーカーとして始めたセッションでない）", { transcript: "other" }],
  ["会話のファイルが読めない", { transcript: "missing" }],
]) {
  test(`${name}ときは、メッセージがあっても待たずに何も出力しない`, () => {
    const { root, input } = setup(options);
    const inbox = join(root, "plan", ".dispatch", "copilot", "inbox");
    if (options.inbox !== false) message(inbox);
    const startedAt = Date.now();
    const r = run(input, "30");
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
    assert.ok(Date.now() - startedAt < 10000, "待たずに終える");
    rmSync(root, { recursive: true, force: true });
  });
}

test("入力が JSON として読めないとき、cwd が無いとき、秒数が誤っているときは、何も出力しない", () => {
  const { root, inbox, input } = setup();
  message(inbox);
  for (const [stdin, seconds] of [
    ["{ 壊れた", "6"],
    ["", "6"],
    [JSON.stringify({ transcriptPath: "x" }), "6"],
    [JSON.stringify({ cwd: join(root, "missing") }), "6"],
    [input, "ten"],
    [input, "0"],
  ]) {
    const r = run(stdin, seconds);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "", `入力 ${stdin.slice(0, 20)} 秒数 ${seconds}`);
  }
  rmSync(root, { recursive: true, force: true });
});
