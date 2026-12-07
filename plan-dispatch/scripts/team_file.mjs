// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ngram
//
// plan-dispatch のスクリプト（team_check.mjs、team_update.mjs、team_report.mjs）が共有する、チームのファイルの読み書きと判定。
// 依存パッケージは無く、Node.js 18 以降の標準機能だけで動く。
//
// - 読み込み：readTeam、readTodo、tasksOf、workersOf、asksOf、summaryLines、readTaskFile、listReports
// - 書き込み：withLock、writeJsonAtomic（読むだけのスクリプトは、この2つを読み込まない）
// - 判定：isActiveTask、activeTasksOf、isOpenAsk
// - 書き方：workerLabel、taskRef、copilotLegend（報告の書き方の決まり。mod の register.tsx にも同じ書き方がある）
//
// team.json の形の説明は、plan-dispatch/SKILL.md の「チームのファイル」にある。

import { closeSync, existsSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// ---- 場所 ----

export const dispatchDir = (root) => join(root, "plan", ".dispatch");
export const teamDir = (root, teamId) => join(dispatchDir(root), teamId);
export const teamPath = (root, teamId) => join(teamDir(root, teamId), "team.json");
// ToDo（ルートに1つ）。保留にした判断待ちの事項とタスクも、from 付きの ToDo としてここに入る。
export const todoPath = (root) => join(dispatchDir(root), "todo.json");
export const reportsDir = (root, teamId) => join(teamDir(root, teamId), "reports");

// 今の日時（UTC の ISO 8601、末尾が Z）。sentAt、doneAt などに書く。
export const isoNow = () => new Date().toISOString();

// ---- 読み込み ----

// JSON のファイルを読む。読めないか、オブジェクトでなければ例外を投げる（メッセージにパスを含める）。
function readJsonObject(path) {
  let data;
  try {
    data = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`${path} を読めない（${err?.message ?? err}）`);
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new Error(`${path} が JSON のオブジェクトでない`);
  return data;
}

// team.json を読む。中身は書き換えずに返す（書き戻すときに、知らないキーを落とさないため）。
// 欠けた一覧は、tasksOf、workersOf、asksOf で補って読む。
export const readTeam = (root, teamId) => readJsonObject(teamPath(root, teamId));

// todo.json を読む。ファイルが無ければ、ToDo の無い雛形（assets/todo.json と同じ形）を返す。読めない JSON なら例外を投げる。
// todos の項目は書き換えずに返す（保留から入った ToDo の from と fromTeam、知らないキーも、書き戻すときに落とさないため）。
// id の無い項目は、無いものとして読む。
export function readTodo(root) {
  const path = todoPath(root);
  if (!existsSync(path)) return { version: 1, todos: [], updatedAt: "" };
  const data = readJsonObject(path);
  return { ...data, todos: Array.isArray(data.todos) ? data.todos.filter((t) => t && typeof t.id === "string") : [] };
}

// team.json の一覧。今までの team.json（asks が無いなど）や、壊れた項目は、無いものとして読む。
export const tasksOf = (team) => (Array.isArray(team.tasks) ? team.tasks.filter((t) => t && typeof t.id === "string") : []);
export const workersOf = (team) => (Array.isArray(team.workers) ? team.workers.filter((w) => w && typeof w.id === "string") : []);
export const asksOf = (team) => (Array.isArray(team.asks) ? team.asks.filter((a) => a && typeof a.id === "string") : []);

// タスクのファイルの結果の節の要約の、空でない行。
// 「## 結果」の節の中の「### 要約」の行を読み、雛形の括弧の文（「（ワーカーが…）」）と、箇条書きの記号だけの行は除く。
export function summaryLines(markdown) {
  const lines = markdown.replace(/\r\n/gu, "\n").split("\n");
  const start = lines.findIndex((l) => /^## 結果\s*$/u.test(l));
  if (start === -1) return [];
  const end = lines.findIndex((l, i) => i > start && /^## /u.test(l));
  const result = lines.slice(start + 1, end === -1 ? undefined : end);
  const s = result.findIndex((l) => /^### 要約\s*$/u.test(l));
  if (s === -1) return [];
  const e = result.findIndex((l, i) => i > s && /^#{2,3} /u.test(l));
  return result
    .slice(s + 1, e === -1 ? undefined : e)
    .map((l) => l.replace(/^\s*[-*]\s*/u, "").trim())
    .filter((l) => l !== "" && !/^（.*）$/u.test(l));
}

// タスクのファイルの要約と更新日時（ミリ秒）。ファイルが無いか読めなければ null。
export function readTaskFile(root, teamId, taskId) {
  const path = join(teamDir(root, teamId), "tasks", `${taskId}.md`);
  try {
    return { summary: summaryLines(readFileSync(path, "utf8")), mtimeMs: statSync(path).mtimeMs };
  } catch {
    return null;
  }
}

// 報告のファイルの種類。mod が、リーダーのタブに届いたメッセージのうち、この種類のものを reports/ に書く。
export const REPORT_KINDS = ["done", "blocked", "join", "decline"];
const REPORT_NAME = new RegExp(`^(.+)-((?:T|W)[A-Z]*\\d+)-(${REPORT_KINDS.join("|")})\\.json$`, "u");

// reports/ に残っている報告（記録していないもの）を、ファイル名の順（受け取った順）で返す。
// ファイル名は「<受け取った日時>-<対象>-<種類>.json」。中身（word：2行目の一言、from：送り主）は読めれば添える。
// reports/ が無ければ空。名前の形に合わないファイルと、ディレクトリ（done/）は数えない。
export function listReports(root, teamId) {
  const dir = reportsDir(root, teamId);
  let names;
  try {
    names = readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isFile())
      .map((d) => d.name);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names.sort()) {
    const m = name.match(REPORT_NAME);
    if (m === null) continue;
    let body = {};
    try {
      const data = JSON.parse(readFileSync(join(dir, name), "utf8"));
      if (typeof data === "object" && data !== null) body = data;
    } catch {
      // 書きかけか壊れたファイルでも、ファイル名から分かることで数える。
    }
    out.push({
      name,
      receivedAt: m[1],
      target: m[2],
      kind: m[3],
      word: typeof body.word === "string" ? body.word : "",
      from: typeof body.from === "string" ? body.from : "",
    });
  }
  return out;
}

// ---- 判定 ----

// 担当中のタスク：worker があり、status が assigned か blocked で、closed が true でないタスク。
export const isActiveTask = (t) =>
  typeof t.worker === "string" && t.worker !== "" && (t.status === "assigned" || t.status === "blocked") && t.closed !== true;

// そのワーカーの担当中のタスク。
export const activeTasksOf = (team, workerId) => tasksOf(team).filter((t) => isActiveTask(t) && t.worker === workerId);

// 答えを待っている事項：答え（answer）が空で、保留（heldAs）にしていないもの。
export const isOpenAsk = (a) => (typeof a.answer !== "string" || a.answer === "") && !a.heldAs;

// ---- 書き方（報告の書き方の決まり） ----

const COPILOT_SESSION = "copilot";

// タスクIDのあとの全角の括弧に入れる、担当のワーカー名。
// WA04 / 未割り当て / WA02、いなくなった / Copilot / Copilot、要再接続 / WA09、記録に無いワーカー
export function workerLabel(team, workerId) {
  if (typeof workerId !== "string" || workerId === "") return "未割り当て";
  const w = workersOf(team).find((x) => x.id === workerId);
  if (w === undefined) return `${workerId}、記録に無いワーカー`;
  if (w.session === COPILOT_SESSION) return w.status === "gone" ? "Copilot、要再接続" : "Copilot";
  return w.status === "gone" ? `${w.id}、いなくなった` : w.id;
}

// 「T55（WA04）」の形。task はタスクのオブジェクトかタスクID。
export function taskRef(team, task) {
  const t = typeof task === "string" ? tasksOf(team).find((x) => x.id === task) ?? { id: task } : task;
  return `${t.id}（${workerLabel(team, t.worker)}）`;
}

// Copilot のワーカーとワーカーIDの対応（「Copilot：WA03」）。Copilot のワーカーがいなければ null。
export function copilotLegend(team) {
  const ids = workersOf(team)
    .filter((w) => w.session === COPILOT_SESSION)
    .map((w) => w.id);
  return ids.length === 0 ? null : `Copilot：${ids.join("、")}`;
}

// ---- 書き込み ----

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export const LOCK_WAIT_MS = 5000;
export const LOCK_POLL_MS = 50;
export const LOCK_STALE_MS = 30000;

// <path>.lock を排他の作成（wx）で取り、fn を実行してから外す。fn の戻り値を返す。
// 取れなければ LOCK_POLL_MS ごとに LOCK_WAIT_MS まで待ち、待っても取れなければ例外を投げる。
// LOCK_STALE_MS より古いロックは、止まったプロセスのものとみなして消す。
export function withLock(path, fn, { waitMs = LOCK_WAIT_MS, staleMs = LOCK_STALE_MS } = {}) {
  const lock = `${path}.lock`;
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      const fd = openSync(lock, "wx");
      try {
        writeFileSync(fd, JSON.stringify({ pid: process.pid, at: isoNow() }));
      } finally {
        closeSync(fd);
      }
      break;
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      try {
        if (Date.now() - statSync(lock).mtimeMs > staleMs) {
          rmSync(lock, { force: true });
          continue;
        }
      } catch {
        // 待っている間に外れた。すぐに取り直す。
        continue;
      }
      if (Date.now() >= deadline) throw new Error(`${lock} を取れない（${waitMs}ミリ秒待った。ほかの書き込みが終わらないか、ロックが残っている）`);
      sleep(LOCK_POLL_MS);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { force: true });
  }
}

export const RENAME_TRIES = 10;
export const RENAME_WAIT_MS = 100;

// data を JSON にして、一時ファイルに書いてから path にリネームする。読む側が書きかけのファイルを読まないため。
// リネームが EBUSY か EPERM で失敗したら（Windows で、ほかのプロセスが開いているとき）、RENAME_WAIT_MS ごとに RENAME_TRIES 回まで試す。
// 失敗し続けたら一時ファイルを消して例外を投げる。path は前の内容のまま残る。
export function writeJsonAtomic(path, data) {
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  for (let i = 1; ; i++) {
    try {
      renameSync(tmp, path);
      return;
    } catch (err) {
      if ((err?.code === "EBUSY" || err?.code === "EPERM") && i < RENAME_TRIES) {
        sleep(RENAME_WAIT_MS);
        continue;
      }
      rmSync(tmp, { force: true });
      throw err;
    }
  }
}
