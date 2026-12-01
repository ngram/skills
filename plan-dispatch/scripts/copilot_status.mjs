#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ngram
//
// plan-dispatch のリーダーが、送信箱の待機と、Copilot のワーカーのセッションが生きているかを確かめるためのスクリプト。
// 依存パッケージは無く、Node.js 18 以降の標準機能だけで動く。ファイルは読むだけで、何も書かない。
//
// 使い方: node copilot_status.mjs <ルート> <チームID> <ワーカーID> [--session <セッションのID>] [--state-dir <ディレクトリ>]
//
// - <ルート>：plan/.dispatch/ のあるディレクトリ（gitのメインの作業ツリーのルート）
// - --session：team.json のワーカーの copilotSession。分かっていれば、そのセッションだけを見る
// - --state-dir：Copilot のセッションの記録のディレクトリ。既定は、環境変数 COPILOT_HOME があれば <COPILOT_HOME>/session-state、
//   無ければ ~/.copilot/session-state
//
// 出力：1行のJSON。終了コードは、判定できれば（unknown を含む）0、引数が誤っていれば1。
//   {"wait":"running"|"stopped","waitPid":<数か null>,
//    "session":"running"|"shutdown"|"missing"|"unknown","copilotSession":<IDか null>,"name":<名前か null>,
//    "sessions":<見つかったセッションの数>,"lastEvent":<最後のイベントの種類か null>,"updatedAt":<日時か null>}
//
// - wait：送信箱（plan/.dispatch/copilot/outbox/）の印のファイル .waiting.json（wait_message.mjs の --mark が書く）を見る
//   - running：印があり、書かれたプロセスが動いていて、heartbeatAt が30秒より新しい
//   - stopped：上に当たらない（印が無い、プロセスが動いていない、heartbeatAt が古い。再起動などで待機が止まった）
// - session：Copilot の実行環境が保存するセッションの記録（<state-dir>/<セッションのID>/）を見る
//   - セッションの探し方：--session があればそのディレクトリ。無ければ、workspace.yaml の name か、events.jsonl の最初の
//     user.message に、plan/.dispatch/copilot/worker.md のパスとチームID、ワーカーIDが入っているものを探し、
//     created_at が最も新しいものにする（sessions に、見つかった数を出す）
//   - running：inuse.<プロセスID>.lock があり、そのプロセスが動いている（ターンを終えて止まっているセッションも含む）
//   - shutdown：running でなく、events.jsonl の最後の完全な行のイベントが session.shutdown（開き直せる見込みがある）
//   - missing：--session のディレクトリが無い（開き直せない）
//   - unknown：--session が無くて見つからない、running にも shutdown にも当たらない、記録が読めない
//
// 記録の形式は、Copilot の公開されていない内部の形式なので、形式が変わったときは unknown になる。

import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const USAGE =
  "使い方: node copilot_status.mjs <ルート> <チームID> <ワーカーID> [--session <セッションのID>] [--state-dir <ディレクトリ>]";
const STALE_MS = 30000;
// events.jsonl の先頭から user.message を探す長さと、末尾から最後の行を探す長さ。記録は数MBになることがあるため、全体は読まない。
const HEAD_BYTES = 512 * 1024;
const TAIL_BYTES = 256 * 1024;
const WORKER_MD = /plan[\\/]+\.dispatch[\\/]+copilot[\\/]+worker\.md/u;

const isDirectory = (p) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

// プロセスが動いているか。権限が無くて確かめられないとき（EPERM）は、動いているものとする。
function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function waitState(root) {
  try {
    const mark = JSON.parse(readFileSync(join(root, "plan", ".dispatch", "copilot", "outbox", ".waiting.json"), "utf8"));
    const beat = Date.parse(mark.heartbeatAt);
    const running = alive(mark.pid) && Number.isFinite(beat) && Date.now() - beat < STALE_MS;
    return { wait: running ? "running" : "stopped", waitPid: Number.isInteger(mark.pid) ? mark.pid : null };
  } catch {
    return { wait: "stopped", waitPid: null };
  }
}

// ファイルの一部（先頭か末尾）を、文字列で読む。
function readPart(file, bytes, fromEnd) {
  const fd = openSync(file, "r");
  try {
    const size = statSync(file).size;
    const length = Math.min(bytes, size);
    const buf = Buffer.alloc(length);
    readSync(fd, buf, 0, length, fromEnd ? size - length : 0);
    return buf.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

// workspace.yaml の「キー: 値」の行だけを読む。
function workspace(dir) {
  const out = {};
  for (const line of readFileSync(join(dir, "workspace.yaml"), "utf8").split(/\r?\n/u)) {
    const m = line.match(/^([A-Za-z_]+):\s?(.*)$/u);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

const parseLines = (text) =>
  text
    .split(/\r?\n/u)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter((e) => e !== null && typeof e === "object");

// 名前か最初のメッセージが、このチームとワーカーの1行の指示か。チームIDとワーカーIDは、前後に英数字（チームIDは「-」も）が続かないものだけを数える。
function matcher(teamId, workerId) {
  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const team = new RegExp(`(?<![A-Za-z0-9-])${escape(teamId)}(?![A-Za-z0-9-])`, "u");
  const worker = new RegExp(`(?<![A-Za-z0-9])${escape(workerId)}(?![A-Za-z0-9])`, "u");
  return (text) => typeof text === "string" && WORKER_MD.test(text) && team.test(text) && worker.test(text);
}

function firstUserMessage(dir) {
  try {
    const event = parseLines(readPart(join(dir, "events.jsonl"), HEAD_BYTES, false)).find((e) => e.type === "user.message");
    return typeof event?.data?.content === "string" ? event.data.content : null;
  } catch {
    return null;
  }
}

function sessionState(dir) {
  let locks = [];
  try {
    locks = readdirSync(dir)
      .map((name) => name.match(/^inuse\.(\d+)\.lock$/u))
      .filter((m) => m !== null)
      .map((m) => Number(m[1]));
  } catch {
    return { session: "unknown", lastEvent: null };
  }
  let lastEvent = null;
  try {
    const events = parseLines(readPart(join(dir, "events.jsonl"), TAIL_BYTES, true));
    lastEvent = typeof events.at(-1)?.type === "string" ? events.at(-1).type : null;
  } catch {
    lastEvent = null;
  }
  if (locks.some(alive)) return { session: "running", lastEvent };
  if (lastEvent === "session.shutdown") return { session: "shutdown", lastEvent };
  return { session: "unknown", lastEvent };
}

function parseArgs(argv) {
  const positional = [];
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--session" || argv[i] === "--state-dir") {
      if (argv[i + 1] === undefined) return null;
      options[argv[i]] = argv[++i];
    } else if (argv[i].startsWith("--")) {
      return null;
    } else {
      positional.push(argv[i]);
    }
  }
  if (positional.length !== 3 || positional.some((p) => p === "")) return null;
  // セッションのIDは、ディレクトリの名前に使うので、英数字と「-」だけを受け付ける。
  if (options["--session"] !== undefined && !/^[A-Za-z0-9-]+$/u.test(options["--session"])) return null;
  return { root: positional[0], teamId: positional[1], workerId: positional[2], ...options };
}

function main(argv) {
  const args = parseArgs(argv);
  if (args === null) {
    console.error(USAGE);
    return 1;
  }
  const stateDir =
    args["--state-dir"] ??
    (process.env.COPILOT_HOME ? join(process.env.COPILOT_HOME, "session-state") : join(homedir(), ".copilot", "session-state"));
  const result = { ...waitState(args.root), session: "unknown", copilotSession: null, name: null, sessions: 0, lastEvent: null, updatedAt: null };

  const describe = (id) => {
    const dir = join(stateDir, id);
    let ws = {};
    try {
      ws = workspace(dir);
    } catch {
      ws = {};
    }
    return { ...sessionState(dir), copilotSession: id, name: ws.name ?? null, updatedAt: ws.updated_at ?? null };
  };

  if (args["--session"] !== undefined) {
    const id = args["--session"];
    if (!isDirectory(join(stateDir, id))) {
      Object.assign(result, { session: "missing", copilotSession: id });
    } else {
      Object.assign(result, describe(id), { sessions: 1 });
    }
  } else if (isDirectory(stateDir)) {
    const matches = matcher(args.teamId, args.workerId);
    const found = [];
    for (const entry of readdirSync(stateDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const dir = join(stateDir, entry.name);
      let ws = {};
      try {
        ws = workspace(dir);
      } catch {
        ws = {};
      }
      if (matches(ws.name) || matches(firstUserMessage(dir))) found.push({ id: entry.name, createdAt: ws.created_at ?? "" });
    }
    if (found.length > 0) {
      found.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
      Object.assign(result, describe(found[0].id), { sessions: found.length });
    }
  }
  console.log(JSON.stringify(result));
  return 0;
}

process.exitCode = main(process.argv.slice(2));
