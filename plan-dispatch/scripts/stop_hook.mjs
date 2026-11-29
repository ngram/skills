#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ngram
//
// plan-dispatch の Copilot のワーカーが、ターンを終えたあとに受信箱（plan/.dispatch/copilot/inbox/）を待つための、
// Copilot の agentStop のフックのスクリプト。利用者が任意で、ユーザーのフック（~/.copilot/hooks/）に設定する。
// 依存パッケージは無く、Node.js 18 以降の標準機能だけで動く。
//
// 使い方（フックの設定から）: node stop_hook.mjs <フックの timeoutSec と同じ秒数>
//
// - 標準入力のフックの入力（JSON）を読み、次のどれかに当たれば、何も出力せずに終える（ターンはそのまま終わる）
//   - 入力が JSON として読めない、cwd が無い
//   - cwd からたどったルートに plan/.dispatch/copilot/inbox/ が無い
//   - Copilot のワーカー（session が copilot）のいる、進行中（status が active）のチームが無い
//   - 入力の transcriptPath の会話に、plan/.dispatch/copilot/worker.md の指示が無い（ワーカーとして始めたセッションでない）か、
//     会話のファイルが読めない
//   ユーザーのフックは、すべてのリポジトリの Copilot のセッションで動くので、判定できないときは何もしない側に倒す
// - 受信箱に .md が届くまで2秒ごとに読む。届いたら（既にあれば待たずに）、受信箱を処理するよう
//   {"decision":"block","reason":"…"} を出力して終える。受信箱のファイルは動かさない（Copilot が worker.md の手順で処理する）
// - 上限（秒数から5秒を引いた時間）までに届かなければ、何も出力せずに終える。上限の前に終えるのは、フックの
//   timeoutSec で打ち切られると、ログに誤りとして残るため
//
// ルートは、gitのメインの作業ツリーのルート（git worktree list --porcelain の最初の worktree の行）とする。
// gitが無いか、gitのリポジトリでなければ、cwd から親へたどって、plan/.dispatch/copilot/inbox/ のある最初のディレクトリとする。

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const MARGIN_S = 5;
const INTERVAL_MS = 2000;
// 会話の中で、Copilot をワーカーとして始めた1行の指示を見分ける。会話のファイルでは「\」が「\\」と書かれることがある。
const WORKER_INSTRUCTION = /plan[\\/]+\.dispatch[\\/]+copilot[\\/]+worker\.md/u;

const isDirectory = (p) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

// gitのメインの作業ツリーのルート。分からなければ null。
function gitRoot(cwd) {
  try {
    const out = execFileSync("git", ["-C", cwd, "worktree", "list", "--porcelain"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    });
    const line = out.split(/\r?\n/u).find((l) => l.startsWith("worktree "));
    return line ? line.slice("worktree ".length).trim() : null;
  } catch {
    return null;
  }
}

// plan/.dispatch/copilot/inbox/ のあるルート。見つからなければ null。
function findRoot(cwd) {
  const inboxOf = (root) => join(root, "plan", ".dispatch", "copilot", "inbox");
  const git = gitRoot(cwd);
  if (git !== null) return isDirectory(inboxOf(git)) ? git : null;
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if (isDirectory(inboxOf(dir))) return dir;
    if (dirname(dir) === dir) return null;
  }
}

// Copilot のワーカーのいる、進行中のチームがあるか。読めない team.json は数えない。
function hasActiveCopilotTeam(root) {
  const base = join(root, "plan", ".dispatch");
  let names;
  try {
    names = readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return false;
  }
  return names.some((name) => {
    try {
      const team = JSON.parse(readFileSync(join(base, name, "team.json"), "utf8"));
      return team.status === "active" && Array.isArray(team.workers) && team.workers.some((w) => w && w.session === "copilot");
    } catch {
      return false;
    }
  });
}

// このセッションの会話に、ワーカーとして始めた指示があるか。読めなければ false。
function startedAsWorker(transcriptPath) {
  if (typeof transcriptPath !== "string" || transcriptPath === "") return false;
  try {
    return WORKER_INSTRUCTION.test(readFileSync(transcriptPath, "utf8"));
  } catch {
    return false;
  }
}

const oldest = (inbox) => {
  try {
    return readdirSync(inbox, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith(".md"))
      .map((e) => e.name)
      .sort()[0];
  } catch {
    return undefined;
  }
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main(argv, stdin) {
  const seconds = Number(argv[0]);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const deadline = Date.now() + Math.max(1, seconds - MARGIN_S) * 1000;
  let input;
  try {
    input = JSON.parse(stdin);
  } catch {
    return null;
  }
  if (typeof input !== "object" || input === null || typeof input.cwd !== "string" || !existsSync(input.cwd)) return null;
  const root = findRoot(input.cwd);
  if (root === null || !hasActiveCopilotTeam(root) || !startedAsWorker(input.transcriptPath)) return null;
  const copilotDir = join(root, "plan", ".dispatch", "copilot");
  const inbox = join(copilotDir, "inbox");
  for (;;) {
    if (oldest(inbox) !== undefined) {
      const worker = join(copilotDir, "worker.md").replace(/\\/gu, "/");
      return {
        decision: "block",
        reason: `plan-dispatchの受信箱にメッセージが届いた。${worker} の手順の「始めるとき」から、受信箱を処理してください。`,
      };
    }
    if (Date.now() >= deadline || !isDirectory(inbox)) return null;
    await sleep(Math.min(INTERVAL_MS, Math.max(0, deadline - Date.now())));
  }
}

let stdin = "";
try {
  stdin = readFileSync(0, "utf8");
} catch {
  stdin = "";
}
const output = await main(process.argv.slice(2), stdin);
if (output !== null) process.stdout.write(JSON.stringify(output));
