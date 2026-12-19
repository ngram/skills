#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ngram
//
// plan-dispatch のリーダーが、team.json と todo.json を、決まった操作ごとに1行のコマンドで書き換えるためのスクリプト。
// team.json と todo.json を書くのは、このスクリプトだけにする（リーダーが手で書かない）。
// 依存パッケージは無く、Node.js 18 以降の標準機能だけで動く。
//
// 使い方: node team_update.mjs <ルート> <チームIDか-> <操作> <引数>... [--<名前> <値>]...
//
// - <ルート>：plan/.dispatch/ のあるディレクトリ（gitのメインの作業ツリーのルート）
// - <チームIDか->：ToDo の操作（todo add、todo remove）は、チームに属さないので - を受け付ける。create は、チームIDを自分で決めるので - だけを受け付ける
//
// 操作（詳しいことは plan-dispatch/SKILL.md と、plan/20261207_plan-dispatch-leader-ledger.md の「記録のスクリプトの操作」）：
//   create --leader <名前> --ref <参照> --sessions <名前,名前,...> --invoked-as <呼ばれた名前（先頭の / は省ける）> [--plan <Planのファイル>] [--max-agents <数>] [--new]
//   invite <ワーカーID> <セッション名> [--ref <参照>]
//   join <ワーカーID> <セッション名> <セッションのID> [--ref <参照>] [--copilot-session <ID>]
//   decline <ワーカーID>
//   reinvite <ワーカーID>
//   resend <ワーカーID> [--kind assign|answer] [<答え>]
//   rename <ワーカーID> [--session <セッション名>] [--ref <参照>] [--session-id <ID>] [--copilot-session <ID>]
//   leader <セッション名> [--ref <参照>] [--session-id <ID>]
//   add <タスクID> --title <題名> --problem <問題> --approach <対応方針> [--depends T01,T02] [--goal planned|implemented|merged] [--chain <タスクID>]
//   chain <最初のタスクID> [<タスクID>...]
//   assign <タスクID> <ワーカーID>
//   done <タスクID> <一言>
//   blocked <タスクID> <一言>
//   answer <タスクID> [<答え>]
//   check <タスクID> [--goal planned|implemented|merged]
//   commit <タスクID>...
//   pr <PRの番号> <タスクID>...
//   merged <タスクID>... | merged --pr <PRの番号>
//   unmerged <PRの番号> [--close]
//   close <タスクID> [--hold <理由>] [--asks keep|drop|hold] [--summary <保留の理由>]
//   unassign <タスクID>
//   idle <ワーカーID>
//   gone <ワーカーID> [--keep]
//   discard <報告のファイル名>
//   ask <タスクIDか-> <内容> | ask <タスクIDか-> --plan <Planのファイル>
//   resolve <事項のID> <答えの要約>
//   hold <事項のID> --summary <保留の理由> [--title <タスク名>] [--problem <問題>] [--approach <対応方針>]
//   todo add --title <タスク名> --summary <概要> [--problem <問題>] [--approach <対応方針>] [--plan <Planのファイル>] [--related T03,TD02] [--from <事項のIDかタスクID> --from-team <チームID>]
//   todo remove <ToDoのID> [--resume]
//   status <active|done|stopped>
//
// 出力：変えた値を1行のJSONで出す。assign と answer は、続けて、送るメッセージの本文（1行目と2行目）をそのまま出す。
// 終了コード：0は記録した、1は引数の誤りかファイルを読み書きできない、2は決まりに反するので記録しなかった（理由を標準エラーに出す）。
//
// 日時（sentAt、doneAt、askedAt など）は、このスクリプトが UTC のミリ秒まで書く。
// team.json と todo.json は、ロック（<ファイル>.lock）を取ってから読み、一時ファイルに書いてリネームする（team_file.mjs）。
// 両方を書く操作（hold、close --hold、close --asks hold、todo remove --resume）は、todo.json、team.json の順にロックを取り、
// 先に todo.json を書き、team.json の書き込みが失敗したら todo.json を元に戻す。

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  activeTasksOf,
  asksOf,
  dispatchDir,
  isActiveTask,
  isOpenAsk,
  isoNow,
  listReports,
  readTeam,
  readTodo,
  reportsDir,
  tasksOf,
  teamDir,
  teamPath,
  todoPath,
  withLock,
  workersOf,
  writeJsonAtomic,
} from "./team_file.mjs";

const USAGE = "使い方: node team_update.mjs <ルート> <チームIDか-> <操作> <引数>...（操作の一覧はスクリプトの先頭のコメント）";

// 題名とタスク名の上限（進捗のペインで、行の最後の列に収めるため）と、対応方針と一言を合わせた上限（ペインの状況の行に収めるため）。
const TITLE_MAX = 18;
const NOTE_MAX = 38;
// 問題と対応方針の上限（ペインの1行に収めるため。対応方針は、後ろに一言を添えるので短くする）。
const PROBLEM_MAX = 38;
const APPROACH_MAX = 30;
const GOALS = ["planned", "implemented", "merged"];
const HOLD_PREFIX = "保留：";
// Copilotのワーカーのセッション名（SKILL.md の「Copilotのワーカー」）。
const COPILOT = "copilot";

class UsageError extends Error {}
class RuleError extends Error {}

const len = (s) => [...(s ?? "")].length;
const cut = (s, n) => {
  const chars = [...(s ?? "")];
  return chars.length <= n ? chars.join("") : `${chars.slice(0, n - 1).join("")}…`;
};
const list = (s) => (s === undefined || s === "" ? [] : String(s).split(/[,、]/u).map((x) => x.trim()).filter(Boolean));

// ---- 引数 ----

// 操作ごとの、値を取るオプションと、値を取らないオプション。
const OPTIONS = {
  create: { values: ["leader", "ref", "sessions", "invoked-as", "plan", "max-agents"], flags: ["new"] },
  invite: { values: ["ref"] },
  join: { values: ["ref", "copilot-session"] },
  resend: { values: ["kind"] },
  rename: { values: ["session", "ref", "session-id", "copilot-session"] },
  leader: { values: ["ref", "session-id"] },
  gone: { flags: ["keep"] },
  add: { values: ["title", "problem", "approach", "depends", "goal", "chain"] },
  check: { values: ["goal"] },
  merged: { values: ["pr"] },
  unmerged: { flags: ["close"] },
  close: { values: ["hold", "asks", "summary"] },
  ask: { values: ["plan"] },
  hold: { values: ["summary", "title", "problem", "approach"] },
  "todo add": { values: ["title", "summary", "problem", "approach", "plan", "related", "from", "from-team"] },
  "todo remove": { flags: ["resume"] },
};

function parse(op, rest) {
  const spec = OPTIONS[op] ?? {};
  const values = new Set(spec.values ?? []);
  const flags = new Set(spec.flags ?? []);
  const pos = [];
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      const name = a.slice(2);
      if (flags.has(name)) opts[name] = true;
      else if (values.has(name)) {
        if (i + 1 >= rest.length) throw new UsageError(`--${name} に値が無い`);
        opts[name] = rest[++i];
      } else throw new UsageError(`${op} に --${name} は無い`);
    } else pos.push(a);
  }
  return { pos, opts };
}

const need = (cond, msg) => {
  if (!cond) throw new UsageError(msg);
};
const rule = (cond, msg) => {
  if (!cond) throw new RuleError(msg);
};

// ---- 読み書き ----

const nextNumber = (ids, prefix) =>
  ids.reduce((max, id) => {
    const m = String(id).match(new RegExp(`^${prefix}(\\d+)$`, "u"));
    return m ? Math.max(max, Number(m[1])) : max;
  }, 0) + 1;
const formatId = (prefix, n, existing) => {
  const width = n >= 100 || existing.some((id) => new RegExp(`^${prefix}\\d{3,}$`, "u").test(id)) ? 3 : 2;
  return `${prefix}${String(n).padStart(width, "0")}`;
};

function writeTeam(root, teamId, team) {
  team.updatedAt = isoNow();
  writeJsonAtomic(teamPath(root, teamId), team);
}

function writeTodo(root, todo) {
  todo.updatedAt = isoNow();
  mkdirSync(dispatchDir(root), { recursive: true });
  writeJsonAtomic(todoPath(root), todo);
}

// team.json をロックの中で読み、fn で書き換えて書き戻す。fn の戻り値を返す。
function updateTeam(root, teamId, fn) {
  const path = teamPath(root, teamId);
  if (!existsSync(path)) throw new UsageError(`team.json が無い: ${path}`);
  return withLock(path, () => {
    const team = readTeam(root, teamId);
    const out = fn(team);
    writeTeam(root, teamId, team);
    return out;
  });
}

// todo.json をロックの中で読み、fn で書き換えて書き戻す。
function updateTodo(root, fn) {
  mkdirSync(dispatchDir(root), { recursive: true });
  return withLock(todoPath(root), () => {
    const todo = readTodo(root);
    const out = fn(todo);
    writeTodo(root, todo);
    return out;
  });
}

// todo.json と team.json の両方を書く。fn(todo, team) が両方を書き換える。
// todo.json を先に書き、team.json の書き込みが失敗したら、todo.json を元の内容に戻す。
function updateBoth(root, teamId, fn) {
  const tp = teamPath(root, teamId);
  if (!existsSync(tp)) throw new UsageError(`team.json が無い: ${tp}`);
  mkdirSync(dispatchDir(root), { recursive: true });
  return withLock(todoPath(root), () =>
    withLock(tp, () => {
      const todo = readTodo(root);
      const before = existsSync(todoPath(root)) ? readFileSync(todoPath(root), "utf8") : null;
      const team = readTeam(root, teamId);
      const out = fn(todo, team);
      writeTodo(root, todo);
      try {
        writeTeam(root, teamId, team);
      } catch (err) {
        if (before !== null) writeJsonAtomic(todoPath(root), JSON.parse(before));
        throw err;
      }
      return out;
    }),
  );
}

// ToDo を足す。todo.json の lastNumber（外した番号を使い直さないための、最後に振った番号）を進める。
function addTodo(todo, item) {
  const ids = todo.todos.map((t) => t.id);
  const n = Math.max(nextNumber(ids, "TD"), (Number.isInteger(todo.lastNumber) ? todo.lastNumber : 0) + 1);
  const id = formatId("TD", n, ids);
  todo.lastNumber = n;
  const entry = { id, title: item.title, summary: item.summary };
  // 問題と対応方針は、あるときだけ書く（無ければ、ペインは概要の先頭の行を表示する）。
  if (item.problem) entry.problem = item.problem;
  if (item.approach) entry.approach = item.approach;
  Object.assign(entry, { plan: item.plan ?? "", related: item.related ?? [], createdAt: isoNow() });
  if (item.from) {
    entry.from = item.from;
    entry.fromTeam = item.fromTeam;
  }
  todo.todos.push(entry);
  return entry;
}

// 記録した報告のファイルを reports/done/ に移す。対象と種類が同じで、最も古いもの。無ければ null。
function moveReport(root, teamId, target, kind) {
  const r = listReports(root, teamId).find((x) => x.target === target && x.kind === kind);
  if (r === undefined) return null;
  const dir = reportsDir(root, teamId);
  mkdirSync(join(dir, "done"), { recursive: true });
  try {
    renameSync(join(dir, r.name), join(dir, "done", r.name));
    return r.name;
  } catch {
    return null;
  }
}

// ---- 判定の部品 ----

const findTask = (team, id) => {
  const t = tasksOf(team).find((x) => x.id === id);
  rule(t !== undefined, `タスク${id}が team.json に無い`);
  return t;
};
const findWorker = (team, id) => {
  const w = workersOf(team).find((x) => x.id === id);
  rule(w !== undefined, `ワーカー${id}が team.json に無い`);
  return w;
};
const isFinished = (t) => t.status === "done" || t.closed === true;

function checkNote(task, word) {
  const room = NOTE_MAX - len(task.approach);
  rule(
    len(word) <= room,
    `一言（${len(word)}文字）が長い。対応方針（${len(task.approach)}文字）と合わせて${NOTE_MAX}文字に収めるため、一言を${Math.max(room, 0)}文字以内に縮めて実行し直す`,
  );
}

// 問題と対応方針：1行で、上限の文字数以内。value が undefined なら確かめない（省いたとき）。
function checkLine(value, max, what) {
  if (value === undefined) return;
  need(value !== "", `${what}が空`);
  rule(!/[\r\n]/u.test(value), `${what}は1行で書く`);
  rule(len(value) <= max, `${what}（${len(value)}文字）が長い。${max}文字以内にする`);
}

function checkTitle(title, what) {
  need(typeof title === "string" && title !== "", `${what}が無い`);
  rule(len(title) <= TITLE_MAX, `${what}（${len(title)}文字）が長い。${TITLE_MAX}文字以内にする`);
}

// ワーカーを、そのタスクの報告を受けた状態にする（報告の受け付け方）。
function releaseWorker(team, task) {
  const w = workersOf(team).find((x) => x.id === task.worker);
  if (w === undefined) return;
  if (w.task === task.id) {
    w.task = "";
    if (w.status === "working") w.status = "idle";
  }
  if (w.lastRequest?.task === task.id) w.lastRequest.answered = true;
}

// 一連のタスク（Planから始まり、答えの反映、実装、Planの修正と続くタスク）の印 chain は、最初のタスクのID。
// 指定したタスクに chain があればその値を、無ければそのタスクのIDを返し、そのタスクにも chain を書く（同じ chain の値で、最初のタスクも数えるため）。
function chainRoot(team, id) {
  const t = findTask(team, id);
  if (typeof t.chain === "string" && t.chain !== "") return t.chain;
  t.chain = id;
  return id;
}

// 同じ chain にマージ済みのタスクがあれば、作業を終えたコミットの対象の無いタスク（goal が planned か implemented）に closed を付ける。
// 終わっていないタスクが残っていれば、どれも閉じずに、その一覧を返す。マージ済みのタスクが無ければ null。
function closeChain(team, chain, at) {
  const members = tasksOf(team).filter((t) => t.chain === chain);
  if (!members.some((t) => t.status === "done" && t.delivery === "merged")) return null;
  const waiting = members.filter((t) => !isFinished(t)).map((t) => t.id);
  if (waiting.length > 0) return { chain, closed: [], waiting };
  const closed = members
    .filter((t) => t.status === "done" && t.closed !== true && (t.goal === "planned" || t.goal === "implemented"))
    .map((t) => {
      t.closed = true;
      if (typeof t.doneAt !== "string" || t.doneAt === "") t.doneAt = at;
      return t.id;
    });
  return { chain, closed, waiting };
}

// ---- git ----

// パスがgitの管理外（git check-ignore で除外される）か。管理外なら true、管理下（未追跡を含む）なら false、確かめられなければ null。
function isIgnored(root, path) {
  const r = spawnSync("git", ["check-ignore", "-q", "--", path], { cwd: root, encoding: "utf8", shell: false });
  if (r.status === 0) return true;
  if (r.status === 1) return false;
  return null;
}

// タスクのファイルのパスの書き方（絶対パス、バッククォート、括弧の注記）を、ルートからの相対パスにする。ルートの外なら null。
function toRelative(root, raw) {
  const p = raw.replace(/`/gu, "").trim();
  if (p === "") return null;
  const abs = isAbsolute(p) ? p : resolve(root, p);
  const rel = relative(resolve(root), abs).replace(/\\/gu, "/");
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
  return rel;
}

// Markdown の節（見出しの行の正規表現）の箇条書きの行（記号を除いたもの）。
function bulletsOf(markdown, heading, within) {
  let lines = markdown.replace(/\r\n/gu, "\n").split("\n");
  if (within !== undefined) {
    const s = lines.findIndex((l) => within.test(l));
    if (s === -1) return [];
    const e = lines.findIndex((l, i) => i > s && /^## /u.test(l));
    lines = lines.slice(s + 1, e === -1 ? undefined : e);
  }
  const s = lines.findIndex((l) => heading.test(l));
  if (s === -1) return [];
  const level = lines[s].match(/^#+/u)[0].length;
  const e = lines.findIndex((l, i) => i > s && new RegExp(`^#{1,${level}} `, "u").test(l));
  return lines
    .slice(s + 1, e === -1 ? undefined : e)
    .filter((l) => /^\s*[-*]\s+/u.test(l))
    .map((l) => l.replace(/^\s*[-*]\s+/u, "").trim());
}

// 箇条書きの1行からパスを取り出す。バッククォートがあればその中、無ければ括弧の注記を除いて「、」で分ける。
function pathsOfBullet(line) {
  const quoted = [...line.matchAll(/`([^`]+)`/gu)].map((m) => m[1]);
  if (quoted.length > 0) return [quoted[0]];
  return line
    .replace(/（[^）]*）/gu, "")
    .replace(/\([^)]*\)/gu, "")
    .split("、")
    .map((x) => x.trim())
    .filter((x) => x !== "" && /[./\\]/u.test(x));
}

const taskFilePath = (root, teamId, taskId) => join(teamDir(root, teamId), "tasks", `${taskId}.md`);
const readTaskMarkdown = (root, teamId, taskId) => {
  try {
    return readFileSync(taskFilePath(root, teamId, taskId), "utf8");
  } catch {
    return null;
  }
};

// パスの一覧から goal を決める。すべて管理外なら、Plan（plan/ の直下の .md）だけなら planned、ほかは implemented。
// 管理下が1つでもあれば merged。確かめられなければ null。
function goalOfPaths(root, paths) {
  let allIgnored = true;
  for (const p of paths) {
    const ig = isIgnored(root, p);
    if (ig === null) return null;
    if (!ig) allIgnored = false;
  }
  if (!allIgnored) return "merged";
  return paths.every((p) => /^plan\/[^/]+\.md$/u.test(p)) ? "planned" : "implemented";
}

// ---- 操作 ----

const ops = {};

ops.status = ({ root, teamId, pos }) => {
  need(pos.length === 1 && ["active", "done", "stopped"].includes(pos[0]), "status <active|done|stopped>");
  return updateTeam(root, teamId, (team) => {
    team.status = pos[0];
    return { op: "status", status: pos[0] };
  });
};

ops.invite = ({ root, teamId, pos, opts }) => {
  need(pos.length === 2, "invite <ワーカーID> <セッション名> [--ref <参照>]");
  const [id, session] = pos;
  return updateTeam(root, teamId, (team) => {
    team.workers = workersOf(team);
    let w = team.workers.find((x) => x.id === id);
    rule(w === undefined || w.status === "gone", `ワーカー${id}は既にいる（${w?.status}）`);
    if (w === undefined) {
      w = { id };
      team.workers.push(w);
    }
    Object.assign(w, { session, ref: opts.ref ?? w.ref ?? "", sessionId: w.sessionId ?? "", status: "invited", task: "", lastRequest: { kind: "invite", task: "", answered: false } });
    return { op: "invite", worker: id, session };
  });
};

ops.join = ({ root, teamId, pos, opts }) => {
  need(pos.length === 3, "join <ワーカーID> <セッション名> <セッションのID> [--ref <参照>] [--copilot-session <ID>]");
  const [id, session, sessionId] = pos;
  rule(opts["copilot-session"] === undefined || session === COPILOT, `--copilot-session は、Copilotのワーカー（セッション名が${COPILOT}）にだけ付ける`);
  const out = updateTeam(root, teamId, (team) => {
    team.workers = workersOf(team);
    let w = team.workers.find((x) => x.id === id);
    if (w === undefined) {
      w = { id, task: "" };
      team.workers.push(w);
    }
    w.session = session;
    w.sessionId = sessionId;
    if (opts.ref !== undefined) w.ref = opts.ref;
    else if (w.ref === undefined) w.ref = "";
    // 担当中のタスクがあるワーカーは、参加し直しても空いている状態にしない（作業中のまま）。
    const busy = activeTasksOf(team, id);
    w.status = busy.length > 0 ? "working" : "idle";
    if (busy.length === 0) w.task = "";
    if (w.lastRequest?.kind === "invite") w.lastRequest.answered = true;
    if (opts["copilot-session"] !== undefined) w.copilotSession = opts["copilot-session"];
    return { op: "join", worker: id, session, sessionId, status: w.status };
  });
  out.report = moveReport(root, teamId, id, "join");
  return out;
};

// decline を受けたワーカーを外す。担当中のタスクがあるワーカーは、外さずに gone にする。
ops.decline = ({ root, teamId, pos }) => {
  need(pos.length === 1, "decline <ワーカーID>");
  const id = pos[0];
  const out = updateTeam(root, teamId, (team) => {
    findWorker(team, id);
    const busy = activeTasksOf(team, id);
    rule(busy.length === 0, `ワーカー${id}には担当中のタスク（${busy.map((t) => t.id).join("、")}）がある。外さずに gone で扱う`);
    team.workers = workersOf(team).filter((w) => w.id !== id);
    return { op: "decline", worker: id };
  });
  out.report = moveReport(root, teamId, id, "decline");
  return out;
};

// Copilotのワーカーを、同じワーカーIDで招待し直す。担当中のタスクは assigned のまま残し、ワーカーの task にも残す。
ops.reinvite = ({ root, teamId, pos }) => {
  need(pos.length === 1, "reinvite <ワーカーID>");
  const id = pos[0];
  return updateTeam(root, teamId, (team) => {
    const w = findWorker(team, id);
    rule(w.session === COPILOT, `ワーカー${id}はCopilotのワーカーでない（${w.session}）。Claude Codeのワーカーは、gone のあとに invite で招待し直す`);
    const busy = activeTasksOf(team, id);
    w.status = "invited";
    w.task = busy[0]?.id ?? "";
    w.copilotSession = "";
    w.lastRequest = { kind: "invite", task: "", answered: false };
    return { op: "reinvite", worker: id, task: w.task };
  });
};

// 参加し直したワーカーに、担当中のタスクの依頼（assign か answer）を送り直す。新しい割り当てではないので、割り当ての前の確認はしない。
ops.resend = ({ root, teamId, pos, opts }) => {
  need(pos.length === 1 || pos.length === 2, "resend <ワーカーID> [--kind assign|answer] [<答え>]");
  need(opts.kind === undefined || ["assign", "answer"].includes(opts.kind), "--kind は assign か answer");
  const [id, text] = pos;
  let kind;
  let taskId;
  const out = updateTeam(root, teamId, (team) => {
    const w = findWorker(team, id);
    rule(w.status !== "gone" && w.status !== "invited", `ワーカー${id}はまだ参加していない（${w.status}）。join を記録してから送り直す`);
    const busy = activeTasksOf(team, id);
    rule(busy.length === 1, busy.length === 0 ? `ワーカー${id}に担当中のタスクが無い。新しい依頼なら assign を使う` : `ワーカー${id}の担当中のタスクが${busy.length}つある（${busy.map((t) => t.id).join("、")}）。突き合わせのスクリプトのずれを先に直す`);
    const t = busy[0];
    rule(t.status === "assigned", `タスク${t.id}は blocked。答えを送るなら answer を使う`);
    const last = w.lastRequest;
    const sameTask = (last?.kind === "assign" || last?.kind === "answer") && last.task === t.id;
    rule(opts.kind !== undefined || sameTask, `ワーカー${id}の最後の依頼（${last?.kind ?? "無し"} ${last?.task ?? ""}）が、担当中のタスク${t.id}の assign か answer でない。--kind で送り直す種類を付ける`);
    kind = opts.kind ?? last.kind;
    taskId = t.id;
    const sentAt = isoNow();
    w.task = t.id;
    w.status = "working";
    w.lastRequest = { kind, task: t.id, answered: false, sentAt };
    return { op: "resend", kind, task: t.id, worker: id, sentAt };
  });
  const path = taskFilePath(root, teamId, taskId).replace(/\\/gu, "/");
  out.message = [`plan-dispatch ${teamId} ${kind} ${taskId}`, kind === "answer" && text !== undefined ? text : path];
  return out;
};

// ワーカーのセッション名、参照、セッションのID、Copilotのセッションを書き換える（名前が変わったとき、Copilotのセッションを見つけたとき）。
ops.rename = ({ root, teamId, pos, opts }) => {
  const keys = ["session", "ref", "session-id", "copilot-session"];
  need(pos.length === 1 && keys.some((k) => opts[k] !== undefined), "rename <ワーカーID> [--session <セッション名>] [--ref <参照>] [--session-id <ID>] [--copilot-session <ID>]（オプションを1つ以上）");
  need(opts.session === undefined || opts.session !== "", "--session が空");
  const id = pos[0];
  return updateTeam(root, teamId, (team) => {
    const w = findWorker(team, id);
    const session = opts.session ?? w.session;
    rule(opts["copilot-session"] === undefined || session === COPILOT, `--copilot-session は、Copilotのワーカー（セッション名が${COPILOT}）にだけ付ける`);
    if (opts.session !== undefined) {
      const other = workersOf(team).find((x) => x.id !== id && x.session === opts.session && x.status !== "gone");
      rule(other === undefined, `セッション名${opts.session}は、ワーカー${other?.id}が使っている`);
      w.session = opts.session;
    }
    if (opts.ref !== undefined) w.ref = opts.ref;
    if (opts["session-id"] !== undefined) w.sessionId = opts["session-id"];
    if (opts["copilot-session"] !== undefined) w.copilotSession = opts["copilot-session"];
    return { op: "rename", worker: id, session: w.session, ref: w.ref ?? "", sessionId: w.sessionId ?? "", ...(w.copilotSession !== undefined ? { copilotSession: w.copilotSession } : {}) };
  });
};

// リーダーのセッション名、参照、セッションのIDを書き換える（名前が変わったとき、引き継いだとき）。
ops.leader = ({ root, teamId, pos, opts }) => {
  need(pos.length === 1 && pos[0] !== "", "leader <セッション名> [--ref <参照>] [--session-id <ID>]");
  return updateTeam(root, teamId, (team) => {
    team.leader = pos[0];
    if (opts.ref !== undefined) team.leaderRef = opts.ref;
    if (opts["session-id"] !== undefined) team.leaderSessionId = opts["session-id"];
    return { op: "leader", leader: team.leader, leaderRef: team.leaderRef ?? "", leaderSessionId: team.leaderSessionId ?? "" };
  });
};

ops.add = ({ root, teamId, pos, opts }) => {
  need(pos.length === 1 && /^T\d+$/u.test(pos[0]), "add <タスクID> --title <題名> --problem <問題> --approach <対応方針> [--depends T01,T02] [--goal planned|implemented|merged] [--chain <タスクID>]");
  need(opts.chain === undefined || opts.chain !== "", "--chain が空");
  const id = pos[0];
  checkTitle(opts.title, "題名（--title）");
  need(opts.problem, "問題（--problem）が無い");
  need(opts.approach, "対応方針（--approach）が無い");
  checkLine(opts.problem, PROBLEM_MAX, "問題（--problem）");
  checkLine(opts.approach, APPROACH_MAX, "対応方針（--approach）");
  need(opts.goal === undefined || GOALS.includes(opts.goal), `--goal は ${GOALS.join("、")} のどれか`);
  let goal = opts.goal;
  if (goal === undefined) {
    const md = readTaskMarkdown(root, teamId, id);
    rule(md !== null, `タスクのファイル（${taskFilePath(root, teamId, id)}）が無いので、goal を決められない。先にタスクのファイルを書くか、--goal を付ける`);
    const paths = bulletsOf(md, /^## 編集してよいファイル\s*$/u)
      .flatMap(pathsOfBullet)
      .map((p) => toRelative(root, p))
      .filter((p) => p !== null);
    rule(paths.length > 0, "タスクのファイルの「編集してよいファイル」に、ルートの中のパスが無いので、goal を決められない。--goal を付ける");
    goal = goalOfPaths(root, paths);
    rule(goal !== null, "git check-ignore を実行できないので、goal を決められない。--goal を付ける");
  }
  return updateTeam(root, teamId, (team) => {
    team.tasks = tasksOf(team);
    rule(!team.tasks.some((t) => t.id === id), `タスク${id}は既にある`);
    const dependsOn = list(opts.depends);
    for (const d of dependsOn) rule(team.tasks.some((t) => t.id === d), `先に終わる必要があるタスク${d}が team.json に無い`);
    const entry = { id, title: opts.title, status: "pending", worker: "", dependsOn, problem: opts.problem, approach: opts.approach, delivery: "planned", goal, prs: [], closed: false };
    let chain;
    if (opts.chain !== undefined) {
      rule(team.tasks.some((t) => t.id === opts.chain), `一連のタスクの元のタスク${opts.chain}が team.json に無い`);
      chain = chainRoot(team, opts.chain);
      entry.chain = chain;
    }
    team.tasks.push(entry);
    return { op: "add", task: id, goal, dependsOn, ...(chain !== undefined ? { chain } : {}) };
  });
};

ops.assign = ({ root, teamId, pos }) => {
  need(pos.length === 2, "assign <タスクID> <ワーカーID>");
  const [taskId, workerId] = pos;
  const out = updateTeam(root, teamId, (team) => {
    const t = findTask(team, taskId);
    const w = findWorker(team, workerId);
    // 割り当ての前の確認（SKILL.md の「割り当てと報告の決まり」の1〜3）。
    rule(t.status === "pending" && t.closed !== true, `タスク${taskId}は pending でない（${t.status}${t.closed ? "、closed" : ""}）。既に割り当てているか、終わっている`);
    rule(w.status !== "gone" && w.status !== "invited", `ワーカー${workerId}に割り当てられない（${w.status}）`);
    rule(
      w.lastRequest?.answered !== false,
      `ワーカー${workerId}の前の依頼（${w.lastRequest?.kind} ${w.lastRequest?.task ?? ""}）への報告を、まだ処理していない。タスクのファイルの結果の節を確かめ、報告があれば先に処理する`,
    );
    const busy = activeTasksOf(team, workerId);
    rule(busy.length === 0, `ワーカー${workerId}には、ほかの担当中のタスク（${busy.map((x) => `${x.id}：${x.status}`).join("、")}）がある`);
    const waiting = (t.dependsOn ?? []).filter((d) => {
      const dt = tasksOf(team).find((x) => x.id === d);
      return dt === undefined || !isFinished(dt);
    });
    rule(waiting.length === 0, `先に終わる必要があるタスク（${waiting.join("、")}）が終わっていない`);
    const sentAt = isoNow();
    t.status = "assigned";
    t.worker = workerId;
    w.task = taskId;
    w.status = "working";
    w.lastRequest = { kind: "assign", task: taskId, answered: false, sentAt };
    return { op: "assign", task: taskId, worker: workerId, sentAt };
  });
  out.message = [`plan-dispatch ${teamId} assign ${taskId}`, taskFilePath(root, teamId, taskId).replace(/\\/gu, "/")];
  return out;
};

function report(kind) {
  return ({ root, teamId, pos }) => {
    need(pos.length === 2, `${kind} <タスクID> <一言>`);
    const [taskId, word] = pos;
    need(word !== "", "一言が空");
    const out = updateTeam(root, teamId, (team) => {
      const t = findTask(team, taskId);
      rule(isActiveTask(t), `タスク${taskId}は担当中でない（${t.status}${t.closed ? "、closed" : ""}）。届いたことを利用者に示し、扱いを尋ねる`);
      checkNote(t, word);
      t.status = kind;
      t.note = word;
      if (kind === "done") releaseWorker(team, t);
      else {
        const w = workersOf(team).find((x) => x.id === t.worker);
        if (w?.lastRequest?.task === taskId) w.lastRequest.answered = true;
      }
      return { op: kind, task: taskId, worker: t.worker, note: word };
    });
    out.report = moveReport(root, teamId, taskId, kind);
    return out;
  };
}
ops.done = report("done");
ops.blocked = report("blocked");

ops.answer = ({ root, teamId, pos }) => {
  need(pos.length === 1 || pos.length === 2, "answer <タスクID> [<答え>]");
  const [taskId, text] = pos;
  const out = updateTeam(root, teamId, (team) => {
    const t = findTask(team, taskId);
    rule(t.status === "blocked" && isActiveTask(t), `タスク${taskId}は blocked でない（${t.status}）`);
    const w = findWorker(team, t.worker);
    const sentAt = isoNow();
    t.status = "assigned";
    w.task = taskId;
    w.status = "working";
    w.lastRequest = { kind: "answer", task: taskId, answered: false, sentAt };
    return { op: "answer", task: taskId, worker: w.id, sentAt };
  });
  out.message = [`plan-dispatch ${teamId} answer ${taskId}`, text ?? taskFilePath(root, teamId, taskId).replace(/\\/gu, "/")];
  return out;
};

ops.check = ({ root, teamId, pos, opts }) => {
  need(pos.length === 1, "check <タスクID> [--goal planned|implemented|merged]");
  need(opts.goal === undefined || GOALS.includes(opts.goal), `--goal は ${GOALS.join("、")} のどれか`);
  const taskId = pos[0];
  // 結果の節の「変えたファイル」から、goal の案を出す（実装状況の記録の2）。
  let suggested = null;
  let notice = "";
  if (opts.goal === undefined) {
    const md = readTaskMarkdown(root, teamId, taskId);
    rule(md !== null, `タスクのファイル（${taskFilePath(root, teamId, taskId)}）を読めない`);
    const paths = bulletsOf(md, /^### 変えたファイル\s*$/u, /^## 結果\s*$/u)
      .filter((l) => !/^（.*）$/u.test(l) && !/^なし/u.test(l))
      .flatMap(pathsOfBullet)
      .map((p) => toRelative(root, p))
      .filter((p) => p !== null);
    suggested = paths.length === 0 ? "none" : goalOfPaths(root, paths);
    if (suggested === null) notice = "git check-ignore を実行できないので、goal を確かめなかった";
  }
  return updateTeam(root, teamId, (team) => {
    const t = findTask(team, taskId);
    rule(t.status === "done", `タスク${taskId}は done でない（${t.status}）`);
    const before = t.goal ?? "merged";
    let goal = opts.goal ?? before;
    // merged なのに、変えたファイルがすべてgitの管理外か、ファイルを変えていなければ implemented に下げる。
    // planned か implemented なのに、gitの管理下のファイルを変えていれば merged に上げる。
    if (opts.goal === undefined && suggested !== null) {
      if (before === "merged" && suggested !== "merged") goal = "implemented";
      else if (before !== "merged" && suggested === "merged") goal = "merged";
    }
    if (goal !== before) notice = `goal を${before}から${goal}に書き直した`;
    t.goal = goal;
    if (goal !== "planned" && (t.delivery ?? "planned") === "planned") t.delivery = "implemented";
    if (t.delivery === undefined) t.delivery = "planned";
    return { op: "check", task: taskId, goal, delivery: t.delivery, ...(notice ? { notice } : {}) };
  });
};

ops.commit = ({ root, teamId, pos }) => {
  need(pos.length >= 1, "commit <タスクID>...");
  return updateTeam(root, teamId, (team) => {
    for (const id of pos) {
      const t = findTask(team, id);
      rule(t.status === "done", `タスク${id}は done でない（${t.status}）`);
    }
    for (const id of pos) findTask(team, id).delivery = "committed";
    return { op: "commit", tasks: pos };
  });
};

ops.pr = ({ root, teamId, pos }) => {
  need(pos.length >= 2 && /^\d+$/u.test(pos[0]) && Number(pos[0]) > 0, "pr <PRの番号> <タスクID>...");
  const n = Number(pos[0]);
  const ids = pos.slice(1);
  return updateTeam(root, teamId, (team) => {
    for (const id of ids) findTask(team, id);
    for (const id of ids) {
      const t = findTask(team, id);
      t.prs = Array.isArray(t.prs) ? t.prs : [];
      if (!t.prs.includes(n)) t.prs.push(n);
    }
    return { op: "pr", pr: n, tasks: ids };
  });
};

ops.merged = ({ root, teamId, pos, opts }) => {
  need((pos.length >= 1) !== (opts.pr !== undefined), "merged <タスクID>... か merged --pr <PRの番号>");
  need(opts.pr === undefined || (/^\d+$/u.test(opts.pr) && Number(opts.pr) > 0), "--pr はPRの番号");
  return updateTeam(root, teamId, (team) => {
    const ids = opts.pr !== undefined ? tasksOf(team).filter((t) => Array.isArray(t.prs) && t.prs.includes(Number(opts.pr))).map((t) => t.id) : pos;
    rule(ids.length > 0, `PR #${opts.pr} のタスクが無い`);
    for (const id of ids) findTask(team, id);
    const at = isoNow();
    for (const id of ids) Object.assign(findTask(team, id), { delivery: "merged", doneAt: at });
    // マージしたタスクの一連のタスクを閉じる。
    const chains = [...new Set(ids.map((id) => findTask(team, id).chain).filter((c) => typeof c === "string" && c !== ""))]
      .map((c) => closeChain(team, c, at))
      .filter((r) => r !== null);
    return { op: "merged", tasks: ids, doneAt: at, ...(chains.length > 0 ? { chains } : {}) };
  });
};

// マージされずに閉じられたPRを、タスクの prs から closedPrs に移す。--close なら、そのタスクを閉じてDoneに移す。
ops.unmerged = ({ root, teamId, pos, opts }) => {
  need(pos.length === 1 && /^\d+$/u.test(pos[0]) && Number(pos[0]) > 0, "unmerged <PRの番号> [--close]");
  const n = Number(pos[0]);
  return updateTeam(root, teamId, (team) => {
    const targets = tasksOf(team).filter((t) => Array.isArray(t.prs) && t.prs.includes(n));
    rule(targets.length > 0, `PR #${n} を prs に持つタスクが無い`);
    if (opts.close) {
      const asked = targets.filter((t) => t.closed !== true && asksOf(team).some((a) => isOpenAsk(a) && a.task === t.id));
      rule(asked.length === 0, `タスク（${asked.map((t) => t.id).join("、")}）に、答えを待っている事項がある。--close を外して実行し、close <タスクID> --asks で閉じる`);
    }
    const at = isoNow();
    const out = { op: "unmerged", pr: n, tasks: targets.map((t) => t.id), implemented: [], closed: [] };
    for (const t of targets) {
      t.prs = t.prs.filter((x) => x !== n);
      t.closedPrs = [...(Array.isArray(t.closedPrs) ? t.closedPrs.filter((x) => x !== n) : []), n];
      // PRが残っていなければ、作業は終わっているが、まだどこにも入っていない。
      if (t.prs.length === 0 && (t.delivery === "committed" || t.delivery === "merged")) {
        if (t.delivery === "merged" && t.closed !== true) delete t.doneAt;
        t.delivery = "implemented";
        out.implemented.push(t.id);
      }
      if (opts.close && t.closed !== true) {
        t.closed = true;
        t.doneAt = at;
        // ペインの状況の行に収めるため、close --hold と同じく、対応方針と合わせて38文字に切り詰める。
        t.note = cut(`PR #${n}を閉じた（未マージ）`, Math.max(NOTE_MAX - len(t.approach), 8));
        releaseWorker(team, t);
        out.closed.push(t.id);
      }
    }
    return out;
  });
};

// 一連のタスクを結び付ける。タスクIDを省くと、結び付けずに、閉じられるタスクを閉じ直すだけにする。
ops.chain = ({ root, teamId, pos }) => {
  need(pos.length >= 1, "chain <最初のタスクID> [<タスクID>...]");
  const [first, ...ids] = pos;
  return updateTeam(root, teamId, (team) => {
    for (const id of ids) findTask(team, id);
    const chain = chainRoot(team, first);
    for (const id of ids) {
      const t = findTask(team, id);
      rule(t.chain === undefined || t.chain === "" || t.chain === chain, `タスク${id}は、別の一連のタスク（${t.chain}）に結び付いている`);
    }
    for (const id of ids) findTask(team, id).chain = chain;
    const members = tasksOf(team).filter((t) => t.chain === chain).map((t) => t.id);
    const r = closeChain(team, chain, isoNow());
    return { op: "chain", chain, tasks: members, closed: r?.closed ?? [], waiting: r?.waiting ?? [] };
  });
};

// 判断待ちの事項を保留にし、from 付きの ToDo を足す。
function holdAsk(todo, team, teamId, ask, summary, title, lines = {}) {
  const entry = addTodo(todo, { title: title ?? cut(ask.text, TITLE_MAX), summary, problem: lines.problem, approach: lines.approach, related: ask.task ? [ask.task] : [], from: ask.id, fromTeam: teamId });
  ask.heldAs = entry.id;
  return entry.id;
}

ops.close = ({ root, teamId, pos, opts }) => {
  need(pos.length === 1, "close <タスクID> [--hold <理由>] [--asks keep|drop|hold] [--summary <保留の理由>]");
  need(opts.asks === undefined || ["keep", "drop", "hold"].includes(opts.asks), "--asks は keep、drop、hold のどれか");
  need(opts.hold === undefined || opts.hold !== "", "--hold の理由が空");
  const taskId = pos[0];
  const body = (todo, team) => {
    const t = findTask(team, taskId);
    rule(t.closed !== true, `タスク${taskId}は既に closed`);
    const open = asksOf(team).filter((a) => isOpenAsk(a) && a.task === taskId);
    rule(
      open.length === 0 || opts.asks !== undefined,
      `タスク${taskId}に、答えを待っている事項（${open.map((a) => a.id).join("、")}）がある。扱いを利用者に尋ね、--asks keep（タスクから外して残す）、drop（不要として答え済みにする）、hold（保留にしてToDoに入れる）のどれかを付ける`,
    );
    const at = isoNow();
    const out = { op: "close", task: taskId, doneAt: at };
    if (open.length > 0) {
      out.asks = opts.asks;
      for (const a of open) {
        if (opts.asks === "keep") {
          a.task = "";
          a.text = `${taskId}：${a.text ?? ""}`;
        } else if (opts.asks === "drop") {
          a.answer = `不要（${taskId}を閉じた）`;
          a.answeredAt = at;
        } else {
          out.todos = [...(out.todos ?? []), holdAsk(todo, team, teamId, a, opts.summary ?? `利用者が判断をあとに延ばした（${taskId}を閉じたとき）`)];
        }
      }
    }
    t.closed = true;
    t.doneAt = at;
    if (opts.hold !== undefined) {
      // ペインの状況の行に収めるため、note は対応方針と合わせて38文字に切り詰める。理由の全文は ToDo の summary に残る。
      t.note = cut(`${HOLD_PREFIX}${opts.hold}`, Math.max(NOTE_MAX - len(t.approach), len(HOLD_PREFIX) + 1));
      // 問題と対応方針は、元のタスクのものを写す（タスクの add と同じ上限なので、そのまま収まる）。
      const entry = addTodo(todo, { title: cut(t.title ?? taskId, TITLE_MAX), summary: opts.hold, problem: t.problem, approach: t.approach, related: [taskId], from: taskId, fromTeam: teamId });
      out.todos = [...(out.todos ?? []), entry.id];
      out.note = t.note;
    }
    releaseWorker(team, t);
    return out;
  };
  const usesTodo = opts.hold !== undefined || opts.asks === "hold";
  return usesTodo ? updateBoth(root, teamId, body) : updateTeam(root, teamId, (team) => body(null, team));
};

// 担当中のタスクを pending に戻す（ワーカーが作業していないと分かったとき）。ワーカーを、報告を受けた状態にする。
ops.unassign = ({ root, teamId, pos }) => {
  need(pos.length === 1, "unassign <タスクID>");
  const taskId = pos[0];
  return updateTeam(root, teamId, (team) => {
    const t = findTask(team, taskId);
    rule(isActiveTask(t), `タスク${taskId}は担当中でない（${t.status}${t.closed ? "、closed" : ""}）`);
    const w = workersOf(team).find((x) => x.id === t.worker);
    const others = activeTasksOf(team, t.worker).filter((x) => x.id !== taskId);
    rule(
      w === undefined || w.task !== taskId || others.length === 0,
      `タスク${taskId}は、ワーカー${t.worker}の task（今作業しているもの）。ほかの担当中のタスク（${others.map((x) => x.id).join("、")}）の方を戻す`,
    );
    const from = t.worker;
    t.status = "pending";
    t.worker = "";
    if (w !== undefined) {
      if (w.task === taskId) w.task = "";
      if (others.length === 0 && w.status === "working") {
        w.status = "idle";
        w.task = "";
      }
      if (w.lastRequest?.task === taskId) w.lastRequest.answered = true;
    }
    return { op: "unassign", task: taskId, worker: from, workerStatus: w?.status ?? null };
  });
};

// 担当中のタスクが無いのに working のワーカーを idle にする（突き合わせのスクリプトの idle-busy）。
ops.idle = ({ root, teamId, pos }) => {
  need(pos.length === 1, "idle <ワーカーID>");
  const id = pos[0];
  return updateTeam(root, teamId, (team) => {
    const w = findWorker(team, id);
    rule(w.status === "working", `ワーカー${id}は working でない（${w.status}）`);
    const busy = activeTasksOf(team, id);
    rule(busy.length === 0, `ワーカー${id}には担当中のタスク（${busy.map((t) => t.id).join("、")}）がある`);
    w.status = "idle";
    w.task = "";
    if (w.lastRequest !== undefined) w.lastRequest.answered = true;
    return { op: "idle", worker: id };
  });
};

ops.gone = ({ root, teamId, pos, opts }) => {
  need(pos.length === 1, "gone <ワーカーID> [--keep]");
  const id = pos[0];
  return updateTeam(root, teamId, (team) => {
    const w = findWorker(team, id);
    // --keep：Copilotのセッションが開き直せるとき。担当中のタスクを戻さず、ワーカーの task も残す。
    if (opts.keep) {
      rule(w.session === COPILOT, `--keep は、Copilotのワーカーにだけ付ける（${w.session}）`);
      w.status = "gone";
      return { op: "gone", worker: id, pending: [], kept: activeTasksOf(team, id).map((t) => t.id) };
    }
    const back = activeTasksOf(team, id).map((t) => {
      t.status = "pending";
      t.worker = "";
      return t.id;
    });
    w.status = "gone";
    w.task = "";
    return { op: "gone", worker: id, pending: back };
  });
};

ops.discard = ({ root, teamId, pos }) => {
  need(pos.length === 1 && basename(pos[0]) === pos[0], "discard <報告のファイル名>");
  rule(existsSync(teamPath(root, teamId)), `team.json が無い: ${teamPath(root, teamId)}`);
  const dir = reportsDir(root, teamId);
  rule(existsSync(join(dir, pos[0])), `reports/${pos[0]} が無い`);
  mkdirSync(join(dir, "done"), { recursive: true });
  renameSync(join(dir, pos[0]), join(dir, "done", pos[0]));
  return { op: "discard", report: pos[0] };
};

// Plan の「未確定事項・要確認」の節の、いちばん外側の箇条書き（- か 1.）の1行目を、事項として取り出す。
function planQuestions(markdown) {
  const lines = markdown.replace(/\r\n/gu, "\n").split("\n");
  const s = lines.findIndex((l) => /^## 未確定事項・要確認\s*$/u.test(l));
  if (s === -1) return [];
  const e = lines.findIndex((l, i) => i > s && /^## /u.test(l));
  return lines
    .slice(s + 1, e === -1 ? undefined : e)
    .filter((l) => /^(?:[-*]|\d+\.)\s+/u.test(l))
    .map((l) => l.replace(/^(?:[-*]|\d+\.)\s+/u, "").trim())
    .filter((l) => l !== "");
}

ops.ask = ({ root, teamId, pos, opts }) => {
  const fromPlan = opts.plan !== undefined;
  need(fromPlan ? pos.length === 1 : pos.length === 2, "ask <タスクIDか-> <内容> か ask <タスクIDか-> --plan <Planのファイル>");
  const task = pos[0] === "-" ? "" : pos[0];
  let texts;
  if (fromPlan) {
    const path = isAbsolute(opts.plan) ? opts.plan : resolve(root, opts.plan);
    let md;
    try {
      md = readFileSync(path, "utf8");
    } catch {
      throw new UsageError(`Planのファイルを読めない: ${path}`);
    }
    texts = planQuestions(md);
    rule(texts.length > 0, `Planの「未確定事項・要確認」の節に、箇条書きが無い: ${path}`);
  } else {
    need(pos[1] !== "", "内容が空");
    texts = [pos[1]];
  }
  return updateTeam(root, teamId, (team) => {
    if (task !== "") findTask(team, task);
    team.asks = asksOf(team);
    const at = isoNow();
    const ids = texts.map((text) => {
      const id = formatId("Q", nextNumber(team.asks.map((a) => a.id), "Q"), team.asks.map((a) => a.id));
      team.asks.push({ id, task, text, askedAt: at, answer: "", answeredAt: "" });
      return id;
    });
    return { op: "ask", task: task || null, asks: ids };
  });
};

ops.resolve = ({ root, teamId, pos }) => {
  need(pos.length === 2 && pos[1] !== "", "resolve <事項のID> <答えの要約>");
  const [id, answer] = pos;
  return updateTeam(root, teamId, (team) => {
    const a = asksOf(team).find((x) => x.id === id);
    rule(a !== undefined, `事項${id}が team.json に無い`);
    a.answer = answer;
    a.answeredAt = isoNow();
    return { op: "resolve", ask: id };
  });
};

ops.hold = ({ root, teamId, pos, opts }) => {
  need(pos.length === 1, "hold <事項のID> --summary <保留の理由> [--title <タスク名>] [--problem <問題>] [--approach <対応方針>]");
  need(opts.summary, "保留の理由（--summary）が無い");
  if (opts.title !== undefined) checkTitle(opts.title, "タスク名（--title）");
  checkLine(opts.problem, PROBLEM_MAX, "問題（--problem）");
  checkLine(opts.approach, APPROACH_MAX, "対応方針（--approach）");
  return updateBoth(root, teamId, (todo, team) => {
    const a = asksOf(team).find((x) => x.id === pos[0]);
    rule(a !== undefined, `事項${pos[0]}が team.json に無い`);
    rule(isOpenAsk(a), `事項${pos[0]}は答えを待っていない（${a.heldAs ? `${a.heldAs}に保留済み` : "答え済み"}）`);
    return { op: "hold", ask: a.id, todo: holdAsk(todo, team, teamId, a, opts.summary, opts.title, { problem: opts.problem, approach: opts.approach }) };
  });
};

ops["todo add"] = ({ root, pos, opts }) => {
  need(pos.length === 0, "todo add --title <タスク名> --summary <概要> [--problem <問題>] [--approach <対応方針>] [--plan] [--related] [--from <ID> --from-team <チームID>]");
  checkTitle(opts.title, "タスク名（--title）");
  need(opts.summary, "概要（--summary）が無い");
  checkLine(opts.problem, PROBLEM_MAX, "問題（--problem）");
  checkLine(opts.approach, APPROACH_MAX, "対応方針（--approach）");
  need((opts.from === undefined) === (opts["from-team"] === undefined), "--from と --from-team は組で付ける");
  return updateTodo(root, (todo) => {
    const entry = addTodo(todo, { title: opts.title, summary: opts.summary, problem: opts.problem, approach: opts.approach, plan: opts.plan, related: list(opts.related), from: opts.from, fromTeam: opts["from-team"] });
    return { op: "todo add", todo: entry.id };
  });
};

ops["todo remove"] = ({ root, pos, opts }) => {
  need(pos.length === 1, "todo remove <ToDoのID> [--resume]");
  const id = pos[0];
  if (!opts.resume) {
    return updateTodo(root, (todo) => {
      const i = todo.todos.findIndex((t) => t.id === id);
      rule(i !== -1, `ToDo ${id} が todo.json に無い`);
      todo.todos.splice(i, 1);
      return { op: "todo remove", todo: id };
    });
  }
  // 保留から入った ToDo を、元の事項かタスクに戻してから外す。元のチームが進行中のときだけ。
  const entry = readTodo(root).todos.find((t) => t.id === id);
  rule(entry !== undefined, `ToDo ${id} が todo.json に無い`);
  rule(typeof entry.from === "string" && typeof entry.fromTeam === "string" && entry.from !== "", `ToDo ${id} は保留から入ったものでない（from が無い）。--resume を外す`);
  const fromTeam = entry.fromTeam;
  rule(existsSync(teamPath(root, fromTeam)), `元のチーム${fromTeam}の team.json が無い。今のチームで ask か add をし直してから、--resume を外して実行する`);
  return updateBoth(root, fromTeam, (todo, team) => {
    rule(team.status === "active", `元のチーム${fromTeam}は進行中でない（${team.status}）。今のチームで ask か add をし直してから、--resume を外して実行する`);
    const i = todo.todos.findIndex((t) => t.id === id);
    rule(i !== -1, `ToDo ${id} が todo.json に無い`);
    const out = { op: "todo remove", todo: id, resumed: entry.from, team: fromTeam };
    if (entry.from.startsWith("Q")) {
      const a = asksOf(team).find((x) => x.id === entry.from);
      rule(a !== undefined, `事項${entry.from}が元のチームの team.json に無い`);
      delete a.heldAs;
    } else {
      const t = findTask(team, entry.from);
      t.closed = false;
      t.status = "pending";
      t.worker = "";
      delete t.note;
      delete t.doneAt;
    }
    todo.todos.splice(i, 1);
    return out;
  });
};

// ---- チームを作る ----

const ASSETS = join(dirname(fileURLToPath(import.meta.url)), "..", "assets");
// ほかの操作が受け付けるチームID（main の確認と同じ）。
const TEAM_ID_RE = /^[\w.-]+$/u;
const DEFAULT_MAX_AGENTS = 10;
// Copilotのワーカーの受信箱と送信箱のディレクトリ名。チームIDには使わない。
const RESERVED_TEAM_IDS = [COPILOT];

const pad2 = (n) => String(n).padStart(2, "0");
// 手元の日時の YYYYMMDDHHMM（今までのチームIDと同じく、手元の時刻で作る）。
const localStamp = (d = new Date()) => `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}${pad2(d.getHours())}${pad2(d.getMinutes())}`;

// チームの文字：0 → A、25 → Z、26 → AA…
function letterOf(n) {
  let s = "";
  for (let i = n + 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
}

// 1以上の整数か。
const positiveInt = (v) => typeof v === "string" && /^\d+$/u.test(v.trim()) && Number(v) >= 1;

// git status --porcelain の行から、plan/.dispatch/ の下の行を除く。gitのリポジトリでなければ空。
function baselineOf(root, notices) {
  const r = spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8", shell: false });
  if (r.error || r.status !== 0) {
    if (!r.error && /not a git repository/iu.test(r.stderr ?? "")) return [];
    notices.push("git status を実行できないので、baselineStatus を空にした");
    return [];
  }
  return r.stdout
    .split(/\r?\n/u)
    .filter((l) => l.trim() !== "")
    .filter((l) => !/(?:^.. |"| -> )plan\/\.dispatch\//u.test(l));
}

// plan/.dispatch/ の下のチームの team.json を読む。読めないものは notices に書いて飛ばす。
function readTeams(root, notices) {
  let names;
  try {
    names = readdirSync(dispatchDir(root), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return [];
  }
  const teams = [];
  for (const name of names.sort()) {
    if (!existsSync(teamPath(root, name))) continue;
    try {
      teams.push(readTeam(root, name));
    } catch {
      notices.push(`${name}/team.json を読めないので、チームの文字と重なりの確認から外した`);
    }
  }
  return teams;
}

ops.create = ({ root, pos, opts }) => {
  need(pos.length === 0, "create --leader <名前> --ref <参照> --sessions <名前,名前,...> --invoked-as <呼ばれた名前> [--plan <Planのファイル>] [--max-agents <数>] [--new]");
  for (const k of ["leader", "ref", "sessions", "invoked-as"]) need(typeof opts[k] === "string" && opts[k] !== "", `--${k} が無い`);
  const notices = [];
  // 1. ロックの外で決める値。
  let base = localStamp();
  let planRel = "";
  if (opts.plan !== undefined) {
    const abs = isAbsolute(opts.plan) ? opts.plan : resolve(root, opts.plan);
    need(existsSync(abs), `Planのファイルが無い: ${abs}`);
    planRel = toRelative(root, abs) ?? abs.replace(/\\/gu, "/");
    base = basename(abs, extname(abs)).replace(/\s+/gu, "-");
    rule(TEAM_ID_RE.test(base), `Planのファイル名（${basename(abs)}）から作ったチームID（${base}）に、英数字と _ . - のほかの文字がある。Planのファイル名を英数字に変えるよう、利用者に示す`);
  }
  let maxAgents = DEFAULT_MAX_AGENTS;
  const candidates = [
    ["--max-agents", opts["max-agents"]],
    ["PLAN_DISPATCH_MAX_AGENTS", process.env.PLAN_DISPATCH_MAX_AGENTS],
  ];
  for (const [what, v] of candidates) {
    if (v === undefined || v === "") continue;
    if (positiveInt(v)) {
      maxAgents = Number(v);
      break;
    }
    notices.push(`${what} の値（${v}）は1以上の整数でないので無視した`);
  }
  const sessionId = process.env.CLAUDE_CODE_SESSION_ID ?? "";
  if (sessionId === "") notices.push("CLAUDE_CODE_SESSION_ID が無いので、leaderSessionId を空にした（進捗のペインはこのチームを表示しない）。呼び出しの重なりも確かめていない");
  const baselineStatus = baselineOf(root, notices);
  const sessionsAtStart = opts.sessions.split(",").map((x) => x.trim()).filter(Boolean);
  const template = JSON.parse(readFileSync(join(ASSETS, "team.json"), "utf8"));
  const workerMd = join(ASSETS, "worker.md");
  need(existsSync(workerMd), `worker.md の雛形が無い: ${workerMd}`);

  // 2〜6. ロックの中で、重なりを確かめ、チームの文字とチームIDを決めて作る。
  mkdirSync(dispatchDir(root), { recursive: true });
  return withLock(join(dispatchDir(root), "create"), () => {
    const active = readTeams(root, notices).filter((t) => t.status === "active");
    if (sessionId !== "") {
      const asWorker = active.find((t) => workersOf(t).some((w) => w.sessionId === sessionId));
      rule(asWorker === undefined, `このセッションは、進行中のチーム${asWorker?.teamId}にワーカーとして参加している。参加中のチームが終わってからにする`);
      const asLeader = active.find((t) => t.leaderSessionId === sessionId);
      rule(
        asLeader === undefined || opts.new === true,
        `このセッションは、進行中のチーム${asLeader?.teamId}のリーダー。続きから進めるか、今のチームにタスクを足す。利用者が別のチームを明示的に頼んだときだけ --new を付ける`,
      );
    }
    const used = new Set(active.map((t) => t.teamLetter).filter((x) => typeof x === "string" && x !== ""));
    let li = 0;
    while (used.has(letterOf(li))) li++;
    const teamLetter = letterOf(li);
    let teamId = base;
    let dir;
    for (let n = RESERVED_TEAM_IDS.includes(base) ? 2 : 1; ; n++) {
      teamId = n === 1 ? base : `${base}-${n}`;
      dir = teamDir(root, teamId);
      if (existsSync(dir)) continue;
      try {
        mkdirSync(dir);
        break;
      } catch (err) {
        if (err?.code === "EEXIST") continue;
        throw err;
      }
    }
    try {
      mkdirSync(join(dir, "tasks"));
      copyFileSync(workerMd, join(dir, "worker.md"));
      const team = Object.assign(template, {
        version: 1,
        teamId,
        teamLetter,
        status: "active",
        plan: planRel,
        leader: opts.leader,
        leaderRef: opts.ref,
        leaderSessionId: sessionId,
        // 先頭の / は補う。Git Bash は / で始まる引数をパスとみなして書き換える（/plan-dispatch が C:/Program Files/Git/plan-dispatch になる）ため、/ を除いて渡せるようにする。
        invokedAs: opts["invoked-as"].startsWith("/") ? opts["invoked-as"] : `/${opts["invoked-as"]}`,
        maxAgents,
        sessionsAtStart,
        baselineStatus,
        workers: [],
        tasks: [],
        asks: [],
      });
      writeTeam(root, teamId, team);
    } catch (err) {
      rmSync(dir, { recursive: true, force: true });
      throw err;
    }
    return {
      op: "create",
      teamId,
      dir: resolve(dir).replace(/\\/gu, "/"),
      teamLetter,
      maxAgents,
      leaderSessionId: sessionId,
      ...(notices.length > 0 ? { notice: notices.join("。") } : {}),
    };
  });
};

// ---- 入口 ----

function main(argv) {
  if (argv.length < 3) {
    console.error(USAGE);
    return 1;
  }
  const [root, teamId, first, ...more] = argv;
  const op = first === "todo" ? `todo ${more[0] ?? ""}` : first;
  const rest = first === "todo" ? more.slice(1) : more;
  if (ops[op] === undefined) {
    console.error(`操作 ${op} は無い。${USAGE}`);
    return 1;
  }
  if (root === "" || (teamId === "-" && !op.startsWith("todo ") && op !== "create") || (op === "create" && teamId !== "-") || teamId === "" || (teamId !== "-" && !/^[\w.-]+$/u.test(teamId))) {
    console.error(op === "create" && teamId !== "-" ? "create のチームIDの位置には - を書く（チームIDはスクリプトが決める）" : teamId === "-" ? `${op} にはチームIDが要る（- はToDoの操作と create だけ）` : USAGE);
    return 1;
  }
  try {
    const { pos, opts } = parse(op, rest);
    const out = ops[op]({ root, teamId, pos, opts });
    const { message, ...json } = out;
    console.log(JSON.stringify(json));
    if (message) for (const line of message) console.log(line);
    return 0;
  } catch (err) {
    if (err instanceof RuleError) {
      console.error(`記録しなかった: ${err.message}`);
      return 2;
    }
    if (err instanceof UsageError) {
      console.error(`${err.message}\n${USAGE}`);
      return 1;
    }
    console.error(`読み書きできない: ${err?.message ?? err}`);
    return 1;
  }
}

process.exitCode = main(process.argv.slice(2));
