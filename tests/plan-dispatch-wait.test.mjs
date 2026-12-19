// plan-dispatch/scripts/wait_message.mjs の動作確認。node --test tests/*.test.mjs で実行する。
// 一時的なディレクトリを受信箱に見立て、スクリプトを子プロセスで動かす。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "plan-dispatch", "scripts", "wait_message.mjs");

const box = () => mkdtempSync(join(tmpdir(), "plan-dispatch-wait-"));
const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });

// スクリプトを動かしたまま、終わるのを待つ。
function start(...args) {
  const child = spawn(process.execPath, [SCRIPT, ...args], { stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  const done = new Promise((r) => child.on("close", (status) => r({ status, stdout, stderr })));
  return { done };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 条件がそろうまで、短い間隔で確かめて待つ。Windows では子プロセスの起動に1秒より長くかかることがあり、
// 決まった時間だけ待つと、スクリプトが印を置く前に次の手順に進んでしまう。
async function until(check, timeoutMs = 10000) {
  const end = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > end) throw new Error(`${timeoutMs}ms 待っても条件がそろわなかった`);
    await sleep(50);
  }
}

test("既に届いているメッセージがあれば、待たずにそのパスを出力して0で終わる", () => {
  const dir = box();
  writeFileSync(join(dir, "20261129T010203000Z-assign-T01.md"), "plan-dispatch t assign T01\n");
  const r = run(dir, "5");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), join(dir, "20261129T010203000Z-assign-T01.md"));
});

test("複数のメッセージがあれば、名前の順で最も古いものを選ぶ", () => {
  const dir = box();
  // 書いた順と逆に作り、更新日時ではなく名前で選ぶことを確かめる。
  writeFileSync(join(dir, "20261129T020000000Z-answer-T01.md"), "");
  writeFileSync(join(dir, "20261129T010000000Z-assign-T01.md"), "");
  const r = run(dir, "5");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), join(dir, "20261129T010000000Z-assign-T01.md"));
});

test("待っている間に届いたメッセージを見つけて0で終わる", async () => {
  const dir = box();
  const { done } = start(dir, "20");
  await sleep(1000);
  writeFileSync(join(dir, "20261129T010203000Z-done-T01.md"), "plan-dispatch t done T01\n");
  const r = await done;
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), join(dir, "20261129T010203000Z-done-T01.md"));
});

test("書きかけの .tmp と、done/ の下と、.md でないファイルは無視し、上限を過ぎたら2で終わる", () => {
  const dir = box();
  writeFileSync(join(dir, "20261129T010203000Z-done-T01.md.tmp"), "");
  writeFileSync(join(dir, "note.txt"), "");
  mkdirSync(join(dir, "done"));
  writeFileSync(join(dir, "done", "20261129T000000000Z-assign-T01.md"), "");
  const startAt = Date.now();
  const r = run(dir, "1");
  assert.equal(r.status, 2);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /上限の1秒までに、メッセージが届かなかった/u);
  assert.ok(Date.now() - startAt >= 1000, "上限の時間まで待つ");
});

test("ディレクトリが無ければ1で終わる", () => {
  const r = run(join(box(), "missing"), "5");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /ディレクトリが無い/u);
});

test("待っている途中でディレクトリが消されたら1で終わる", async () => {
  const dir = box();
  const { done } = start(dir, "20");
  await sleep(1000);
  rmSync(dir, { recursive: true, force: true });
  const r = await done;
  assert.equal(r.status, 1);
  assert.match(r.stderr, /ディレクトリが無い/u);
});

test("引数が足りないか、上限が数でなければ、使い方を示して1で終わる", () => {
  for (const args of [[], [box()], [box(), "ten"]]) {
    const r = run(...args);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /使い方: node wait_message\.mjs .* \[--mark\]/u);
  }
});

test("--mark を付けると、待っている間だけ印 .waiting.json を置き、届いたら消す。印はメッセージとして数えない", async () => {
  const dir = box();
  const mark = join(dir, ".waiting.json");
  const { done } = start(dir, "20", "--mark");
  await until(() => existsSync(mark));
  const record = JSON.parse(readFileSync(mark, "utf8"));
  assert.equal(typeof record.pid, "number");
  assert.equal(record.limitSeconds, 20);
  assert.ok(!Number.isNaN(Date.parse(record.startedAt)) && !Number.isNaN(Date.parse(record.heartbeatAt)));
  writeFileSync(join(dir, "20261129T010203000Z-done-T01.md"), "plan-dispatch t done T01\n");
  const r = await done;
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), join(dir, "20261129T010203000Z-done-T01.md"));
  assert.ok(!existsSync(mark), "終わったのに印が残っている");
});

test("--mark の印は、上限で終わったときと、ディレクトリが消されたときにも残さない", async () => {
  const dir = box();
  const r = run(dir, "1", "--mark");
  assert.equal(r.status, 2);
  assert.ok(!existsSync(join(dir, ".waiting.json")));
  const gone = box();
  const { done } = start(gone, "20", "--mark");
  await sleep(1000);
  rmSync(gone, { recursive: true, force: true });
  assert.equal((await done).status, 1);
});

test("--mark の印は、ほかの待機が書き直していれば消さない。--mark が無ければ印を置かない", async () => {
  const dir = box();
  const { done } = start(dir, "3", "--mark");
  // スクリプトが自分の印を置いてから書き直す。先に書き直すと、あとから置かれた印に上書きされる。
  await until(() => existsSync(join(dir, ".waiting.json")));
  const other = { pid: 999999, startedAt: new Date().toISOString(), heartbeatAt: new Date().toISOString(), limitSeconds: 900 };
  writeFileSync(join(dir, ".waiting.json"), JSON.stringify(other));
  assert.equal((await done).status, 2);
  assert.equal(JSON.parse(readFileSync(join(dir, ".waiting.json"), "utf8")).pid, 999999, "ほかの待機の印を消した");
  const plain = box();
  const p = start(plain, "3");
  await sleep(1000);
  assert.ok(!existsSync(join(plain, ".waiting.json")), "--mark が無いのに印を置いた");
  await p.done;
});