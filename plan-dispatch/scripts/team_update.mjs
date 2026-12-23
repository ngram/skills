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
//   sync --agents <ファイルか->
//   add <タスクID> --title <題名> --problem <問題> --approach <対応方針> [--depends T01,T02] [--goal planned|implemented|merged] [--chain <タスクID>]
//   new --title <題名> --problem <問題> --approach <対応方針> --body <ファイルか-> [--depends T01,T02] [--goal planned|implemented|merged] [--chain <タスクID>] [--assign <ワーカーIDかauto>] [--overlap-ok]
//   delegate --skill <呼び出し名> [--args <引数>] [--assign <ワーカーID>] [--depends T01,T02] [--goal planned|implemented|merged] [--overlap-ok]
//   chain <最初のタスクID> [<タスクID>...]
//   depends <タスクID> <先のタスクID>...
//   assign <タスクID> [<ワーカーID>]（ワーカーを省くと、rankWorkers の点数で選ぶ。出力の chosen に理由）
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
// new --chain と chain は、一連のタスクの、作業を終えた最も新しい前のタスクを dependsOn にも書く（linkChain）。
// new は、作業を終えた Plan のタスクと同じ Plan のファイルを編集するのに --chain が無ければ、notice で知らせる。
//
// new の --body と sync の --agents は、- なら標準入力から読む。new はタスクのファイルも書く。sync は ListAgents の出力を受け取り、
// Claude Code のセッションの記録（~/.claude/sessions/*.json。CLAUDE_CONFIG_DIR があればその下）を読むだけで書かない。
//
// delegate は、リーダーのタブで利用者が呼んだスキルを、ワーカーが実行するタスクにする（SKILL.md の「リーダーのタブで呼ばれたスキル」）。
// 題名、問題、対応方針、本文、編集してよいファイルは、引数だけで決める。--assign を省くと new --assign auto と同じ選び方で割り当て、
// 割り当てられるワーカーがいなければ、未割り当てでタスクを作り、出力の waiting に理由を出す。
//
// 出力：変えた値を1行のJSONで出す。assign、answer、new --assign、割り当てた delegate は、続けて、送るメッセージの本文（1行目と2行目）をそのまま出す。
// 終了コード：0は記録した、1は引数の誤りかファイルを読み書きできない、2は決まりに反するので記録しなかった（理由を標準エラーに出す）。
//
// 日時（sentAt、doneAt、askedAt など）は、このスクリプトが UTC のミリ秒まで書く。
// team.json と todo.json は、ロック（<ファイル>.lock）を取ってから読み、一時ファイルに書いてリネームする（team_file.mjs）。
// 両方を書く操作（hold、close --hold、close --asks hold、todo remove --resume）は、todo.json、team.json の順にロックを取り、
// 先に todo.json を書き、team.json の書き込みが失敗したら todo.json を元に戻す。

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  KEEP_SKILLS,
  NOTE_MAX,
  skillCallOf,
  skillNameOf,
  activeTasksOf,
  asksOf,
  changedPaths,
  dispatchDir,
  editablePaths,
  formatId,
  formatWorkerId,
  freeWorkerIds,
  isActiveTask,
  isDispatchPath,
  isOpenAsk,
  isoNow,
  len,
  listReports,
  covers,
  nextNumber,
  overlaps,
  prCommits,
  prFiles,
  prState,
  rankWorkers,
  currentSessionId,
  choiceTarget,
  readPaths,
  readSessions,
  readTaskFile,
  readTeam,
  readTodo,
  reportsDir,
  tasksOf,
  teamDir,
  teamPath,
  toRelative,
  todoPath,
  withLock,
  workersOf,
  writeJsonAtomic,
} from "./team_file.mjs";

const USAGE = "使い方: node team_update.mjs <ルート> <チームIDか-> <操作> <引数>...（操作の一覧はスクリプトの先頭のコメント）";

// 題名とタスク名の上限（進捗のペインで、行の最後の列に収めるため）。
const TITLE_MAX = 18;
// スクリプトが書く note（保留の理由など）の上限。ペインの1行（38文字）から、ラベルの「報告: 」の4文字を引いた数。
const WRITTEN_NOTE_MAX = 34;
// 問題と対応方針の上限（ペインの1行に収めるため）。
const PROBLEM_MAX = 38;
const APPROACH_MAX = 30;
const GOALS = ["planned", "implemented", "merged"];
const HOLD_PREFIX = "保留：";
// Copilotのワーカーのセッション名（SKILL.md の「Copilotのワーカー」）。
const COPILOT = "copilot";

class UsageError extends Error {}
class RuleError extends Error {}

const cut = (s, n) => {
  const chars = [...(s ?? "")];
  return chars.length <= n ? chars.join("") : `${chars.slice(0, n - 1).join("")}…`;
};
// 出力の notice。知らせることが無ければ、キーを出さない。
const noticeOf = (notices) => (notices.length > 0 ? { notice: notices.join("。") } : {});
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
  new: { values: ["title", "problem", "approach", "body", "depends", "goal", "chain", "assign"], flags: ["overlap-ok"] },
  delegate: { values: ["skill", "args", "assign", "depends", "goal"], flags: ["overlap-ok"] },
  sync: { values: ["agents"] },
  check: { values: ["goal"] },
  merged: { values: ["pr"], flags: ["gh"] },
  commit: { flags: ["from-git"] },
  pr: { flags: ["gh"] },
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

function writeTeam(root, teamId, team) {
  team.updatedAt = isoNow();
  writeJsonAtomic(teamPath(root, teamId), team);
}

function writeTodo(root, todo) {
  todo.updatedAt = isoNow();
  mkdirSync(dispatchDir(root), { recursive: true });
  writeJsonAtomic(todoPath(root), todo);
}

// team.json をロックの中で読み、fn で書き換えて書き戻す。fn の戻り値を返す。書き戻せなければ、undo を呼んでから例外を投げる。
function updateTeam(root, teamId, fn, undo = () => {}) {
  const path = teamPath(root, teamId);
  if (!existsSync(path)) throw new UsageError(`team.json が無い: ${path}`);
  return withLock(path, () => {
    const team = readTeam(root, teamId);
    const out = fn(team);
    try {
      writeTeam(root, teamId, team);
    } catch (err) {
      undo();
      throw err;
    }
    return out;
  });
}

// --body と --agents の値の中身。- なら標準入力から、パスならそのファイルから読む。
function readInput(value, what) {
  let text;
  try {
    text = readFileSync(value === "-" ? 0 : value, "utf8");
  } catch (err) {
    throw new UsageError(`${what}を読めない（${err?.message ?? err}）`);
  }
  need(!text.includes("\uFFFD"), `${what}がUTF-8でない。文字コードをUTF-8にして渡す`);
  return text.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n");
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

// ワーカーの一言：1行で、NOTE_MAX 文字以内。
function checkNote(word) {
  rule(!/[\r\n]/u.test(word), "一言は1行で書く");
  rule(len(word) <= NOTE_MAX, `一言（${len(word)}文字）が長い。${NOTE_MAX}文字以内に縮めて実行し直す`);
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

// from の dependsOn をたどって、to に届くか（from が直接か間接に to のあとに並ぶか）。
function reaches(team, from, to) {
  const seen = new Set();
  const queue = [from];
  while (queue.length > 0) {
    const id = queue.pop();
    if (id === to) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    queue.push(...(tasksOf(team).find((x) => x.id === id)?.dependsOn ?? []));
  }
  return false;
}

// t の dependsOn に before を足す。自分自身と、依存が輪になるときは終了コード2。足したら true、既にあれば false。
function addDepends(team, t, before) {
  rule(before !== t.id, `タスク${t.id}を、自分自身のあとに並べることはできない`);
  if ((t.dependsOn ?? []).includes(before)) return false;
  rule(!reaches(team, before, t.id), `タスク${t.id}を${before}のあとに並べると、依存が輪になる（${before}が直接か間接に${t.id}のあとに並んでいる）`);
  t.dependsOn = [...(t.dependsOn ?? []), before];
  return true;
}

// 一連のタスクの引き継ぎを dependsOn にも書く（進捗のペインの依存関係の図に出すため）。依存先は、同じ chain で、tasks[] の中で
// t より前にあり、作業を終えた（isFinished）最も新しいタスクにする。直前のタスクに限らないのは、1つのPlanの実装を同じ chain の
// 複数のタスクに分けて並行して進めるとき、作業中の直前のタスクに依存させると、後のタスクの割り当てが待たされるためである。
// 最初のタスクと、作業を終えた前のタスクが無いときは書かない。書いた依存先のIDを返し、書かなければ null を返す。
function linkChain(team, t) {
  if (typeof t.chain !== "string" || t.chain === "" || t.chain === t.id) return null;
  const tasks = tasksOf(team);
  const before = tasks.slice(0, tasks.indexOf(t)).filter((x) => x.chain === t.chain);
  if (before.some((x) => (t.dependsOn ?? []).includes(x.id))) return null;
  const done = before.filter(isFinished).pop();
  if (done === undefined) return null;
  return addDepends(team, t, done.id) ? done.id : null;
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
  // 前のセッションが動いているかは、sync と同じく、セッションの記録の pid のプロセスで見分ける。記録はロックの外で読む。
  const sessionNotices = [];
  const sessions = session === COPILOT ? [] : readSessions(sessionNotices);
  const notices = [];
  const out = updateTeam(root, teamId, (team) => {
    team.workers = workersOf(team);
    let w = team.workers.find((x) => x.id === id);
    // 使用中：同じIDの、参加済みのワーカー（Copilot、invited、gone を除く）の、別のセッションが動いている。
    if (w !== undefined && (w.status === "idle" || w.status === "working") && w.session !== COPILOT && session !== COPILOT && w.sessionId && w.sessionId !== sessionId) {
      if (sessions === null) notices.push(`ワーカー${id}の前のセッションが動いているかを、セッションの記録を読めないので確かめていない。ListAgents で前のセッション（${w.session}）を確かめる`);
      else rule(!sessions.some((x) => x.sessionId === w.sessionId), `ワーカー${id}は、動いているセッション（${w.session}）が使っている。空いているワーカーID: ${freeWorkerIds(team, 1)[0]}`);
    }
    // 二重の参加：同じセッションが、同じチームの別のワーカーとして記録されている。
    if (session !== COPILOT && sessionId !== "") {
      const other = team.workers.find((x) => x.id !== id && x.status !== "gone" && x.session !== COPILOT && x.sessionId === sessionId);
      rule(other === undefined, `このセッション（${sessionId}）は、ワーカー${other?.id}として参加している。1つのセッションは1つのワーカーIDだけを使う`);
    }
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
    const last = w.lastRequest;
    if (last?.kind === "invite") last.answered = true;
    if (opts["copilot-session"] !== undefined) w.copilotSession = opts["copilot-session"];
    // 参加し直したワーカーの次の扱い。担当中のタスクが無ければ assign、あれば、依頼より後に結果の節が書かれていれば review、
    // そうでなければ resend。blocked のタスクは、ワーカーの報告を受けているので review にする。
    const t = busy[0];
    const sameTask = t !== undefined && (last?.kind === "assign" || last?.kind === "answer") && last.task === t.id;
    const action = t === undefined ? "assign" : t.status === "blocked" || hasResult(root, teamId, { task: t.id, sentAt: sameTask ? last.sentAt : undefined }) ? "review" : "resend";
    const next = { action, task: t?.id ?? "", kind: sameTask ? last.kind : "" };
    return { op: "join", worker: id, session, sessionId, status: w.status, next, ...noticeOf(notices) };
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
    recordSession(t, w, sentAt);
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

// ListAgents の出力を読む。1行目の自分と、ほかのセッションの行（名前、参照、状態）。
// 行の形は「<名前> [<参照>]  ·  interactive  ·  idle  ·  started …」。名前に空白や [ があるので、最初の区切り（·）の直前の [ ] を参照とする。
function parseAgents(text, notices) {
  let self = null;
  const rows = [];
  let total = 0;
  for (const line of text.split("\n")) {
    const me = line.match(/^This session is (.+) \[([^[\]\s]+)\] — /u);
    if (me !== null) {
      self = { session: me[1], ref: me[2] };
      continue;
    }
    total = Math.max(total, Number(line.match(/^[^·]*sessions? \((\d+)\):\s*$/iu)?.[1] ?? 0));
    const row = line.match(/^\s+(.+?) \[([^[\]\s]+)\]\s+·\s+(.*)$/u);
    if (row === null || rows.some((r) => r.ref === row[2])) continue;
    const parts = row[3].split("·").map((x) => x.trim());
    rows.push({ session: row[1], ref: row[2], interactive: parts[0] === "interactive", idle: parts[1] === "idle" });
  }
  if (self === null) throw new Error("ListAgents の出力の1行目（This session is <名前> [<参照>] — …）を読み取れない。rename と leader で1人ずつ書き直す");
  const complete = rows.length >= total;
  if (!complete) notices.push(`ListAgents の一覧の${total}件のうち、${rows.length}件しか読み取れない。一覧が複数のページに分かれていれば、すべてをつなげて渡す`);
  return { self, rows, complete };
}


// 依頼に応える結果が、タスクのファイルに書かれているか（依頼した日時のあとに書かれた要約があるか）。
function hasResult(root, teamId, request) {
  const f = readTaskFile(root, teamId, request.task);
  if (f === null || f.summary.length === 0) return false;
  const sentAt = Date.parse(request.sentAt ?? "");
  return Number.isNaN(sentAt) || f.mtimeMs > sentAt;
}

// ListAgents の出力をもとに、同じセッションの名前と参照をまとめて書き直し、いないワーカー、止まったワーカー、招待の候補を出す。
ops.sync = ({ root, teamId, pos, opts }) => {
  need(pos.length === 0 && opts.agents, "sync --agents <ファイルか->");
  const text = readInput(opts.agents, "ListAgents の出力（--agents）");
  const notices = [];
  const { self, rows, complete } = parseAgents(text, notices);
  const sessions = readSessions(notices);
  const only = (items, fn) => {
    const m = items.filter(fn);
    return m.length === 1 ? m[0] : undefined;
  };
  // 行のセッションの記録。同じ名前の行と記録が、どちらも1つのときだけ決まる。
  const recordOf = (row) => (sessions !== null && only(rows, (r) => r.session === row.session) !== undefined && row.session !== self.session ? only(sessions, (x) => x.session === row.session) : undefined);
  return updateTeam(root, teamId, (team) => {
    const myId = process.env.CLAUDE_CODE_SESSION_ID ?? "";
    const known = typeof team.leaderSessionId === "string" ? team.leaderSessionId : "";
    const isLeader = myId !== "" && known !== "" ? myId === known : self.session === team.leader || (team.leaderRef && self.ref === team.leaderRef);
    rule(isLeader, `このセッション（${self.session}）は、チーム${teamId}のリーダー（${team.leader}）でない。引き継がれているので、リーダーをやめて利用者に知らせる`);
    const out = { op: "sync", updated: [], missing: [], unsure: [], stalled: [] };
    if (team.leader !== self.session || team.leaderRef !== self.ref) {
      out.updated.push({ target: "leader", from: { session: team.leader ?? "", ref: team.leaderRef ?? "" }, to: { ...self } });
      Object.assign(team, { leader: self.session, leaderRef: self.ref });
    }
    const taken = new Set();
    for (const w of workersOf(team)) {
      if (w.session === COPILOT || w.status === "gone") continue;
      const id = w.sessionId ?? "";
      const row = only(rows, (r) => w.ref && r.ref === w.ref) ?? only(rows, (r) => id !== "" && recordOf(r)?.sessionId === id);
      if (row === undefined || taken.has(row)) {
        const alive = sessions?.some((x) => (id !== "" ? x.sessionId === id : x.session === w.session)) === true;
        const reason =
          sessions === null
            ? "参照が一覧に無く、セッションの記録も読めない"
            : alive
              ? "動いているが、一覧のどの行かを決められない（同じ名前のセッションがあるか、一覧に出ていない）"
              : rows.some((r) => r.session === w.session)
                ? "同じ名前の、別のセッションがある"
                : complete
                  ? ""
                  : "一覧の一部しか読み取れない";
        if (reason === "") out.missing.push({ worker: w.id, session: w.session, tasks: activeTasksOf(team, w.id).map((t) => t.id) });
        else out.unsure.push({ worker: w.id, session: w.session, reason });
        continue;
      }
      taken.add(row);
      if (w.session !== row.session || w.ref !== row.ref) {
        out.updated.push({ target: w.id, from: { session: w.session, ref: w.ref ?? "" }, to: { session: row.session, ref: row.ref } });
        Object.assign(w, { session: row.session, ref: row.ref });
      }
      const last = w.lastRequest;
      if (row.idle && last?.answered === false && (last.kind === "invite" || !hasResult(root, teamId, last))) out.stalled.push({ worker: w.id, kind: last.kind, task: last.task ?? "" });
    }
    // 招待の候補。記録を読めなければ、別のセッションかどうかを決められないので出さない。
    if (sessions !== null) {
      const teams = [team, ...readTeams(root, notices).filter((t) => t.teamId !== teamId)];
      // row のセッションが記録されているチーム（リーダーかワーカーとして）。
      const teamsOf = (row) => {
        const sid = recordOf(row)?.sessionId;
        const same = (session, ref, id) => (ref && ref === row.ref) || (sid !== undefined && id ? id === sid : session === row.session);
        return teams.filter((t) => same(t.leader, t.leaderRef, t.leaderSessionId) || workersOf(t).some((w) => same(w.session, w.ref, w.sessionId)));
      };
      const isMember = (row) => teamsOf(row).length > 0;
      const atStart = Array.isArray(team.sessionsAtStart) ? team.sessionsAtStart : [];
      const free = rows.filter((r) => r.interactive && r.idle && !taken.has(r) && !atStart.includes(r.session) && !isMember(r));
      const ids = workersOf(team).map((w) => w.id);
      const prefix = `W${team.teamLetter ?? "A"}`;
      // 名前がワーカーIDのセッション：利用者が /rename で指定したもの。いなくなったワーカーのIDは使い直せる。
      const named = (r) => new RegExp(`^${prefix}\\d+$`, "u").test(r.session) && only(rows, (x) => x.session === r.session) !== undefined && !workersOf(team).some((w) => w.id === r.session && w.status !== "gone");
      ids.push(...free.filter(named).map((r) => r.session));
      out.candidates = free.map((r) => {
        let worker = r.session;
        if (!named(r)) {
          worker = formatWorkerId(team, prefix, nextNumber(ids, prefix), ids);
          ids.push(worker);
        }
        const cwd = recordOf(r)?.cwd;
        const at = cwd ? readPaths(root, [`\`${resolve(cwd).replace(/\\/gu, "/")}/\``]).paths[0] : undefined;
        return { worker, session: r.session, ref: r.ref, named: named(r), ...(at !== undefined ? { otherFolder: isAbsolute(at) } : {}) };
      });
      // 流用できるセッション：完了か中止のチームのリーダーかワーカーとして記録され、進行中のチームには記録されていない、
      // 止まっているセッション。ワーカーIDは、candidates の続きの番号にする。招待するかは、利用者に尋ねてから決める。
      out.reusable = rows
        .filter((r) => r.interactive && r.idle && !taken.has(r))
        .map((r) => ({ r, of: teamsOf(r) }))
        .filter(({ of }) => of.length > 0 && of.every((t) => t.status === "done" || t.status === "stopped"))
        .map(({ r, of }) => {
          const worker = formatWorkerId(team, prefix, nextNumber(ids, prefix), ids);
          ids.push(worker);
          return { worker, session: r.session, ref: r.ref, team: of[of.length - 1].teamId };
        });
    }
    return { ...out, ...noticeOf(notices) };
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

// タスクの題名、問題、対応方針、goal の引数を確かめる（add と new）。
function checkTaskOptions(opts) {
  need(opts.chain === undefined || opts.chain !== "", "--chain が空");
  checkTitle(opts.title, "題名（--title）");
  need(opts.problem, "問題（--problem）が無い");
  need(opts.approach, "対応方針（--approach）が無い");
  checkLine(opts.problem, PROBLEM_MAX, "問題（--problem）");
  checkLine(opts.approach, APPROACH_MAX, "対応方針（--approach）");
  need(opts.goal === undefined || GOALS.includes(opts.goal), `--goal は ${GOALS.join("、")} のどれか`);
}

// 「編集してよいファイル」のパスから goal を決める。決められなければ終了コード2。
function goalOfEditable(root, paths) {
  const inside = paths.filter((p) => !isAbsolute(p));
  rule(inside.length > 0, "「編集してよいファイル」に、ルートの中のパスが無いので、goal を決められない。--goal を付ける");
  const goal = goalOfPaths(root, inside);
  rule(goal !== null, "git check-ignore を実行できないので、goal を決められない。--goal を付ける");
  return goal;
}

// tasks[] にタスクを足す（add と new）。足したタスクを返す。
function addTask(team, id, opts, goal) {
  team.tasks = tasksOf(team);
  rule(!team.tasks.some((t) => t.id === id), `タスク${id}は既にある`);
  const dependsOn = list(opts.depends);
  for (const d of dependsOn) rule(team.tasks.some((t) => t.id === d), `先に終わる必要があるタスク${d}が team.json に無い`);
  const entry = { id, title: opts.title, status: "pending", worker: "", dependsOn, problem: opts.problem, approach: opts.approach, delivery: "planned", goal, prs: [], closed: false };
  if (opts.chain !== undefined) {
    rule(team.tasks.some((t) => t.id === opts.chain), `一連のタスクの元のタスク${opts.chain}が team.json に無い`);
    entry.chain = chainRoot(team, opts.chain);
  }
  team.tasks.push(entry);
  linkChain(team, entry);
  return entry;
}

ops.add = ({ root, teamId, pos, opts }) => {
  need(pos.length === 1 && /^T\d+$/u.test(pos[0]), "add <タスクID> --title <題名> --problem <問題> --approach <対応方針> [--depends T01,T02] [--goal planned|implemented|merged] [--chain <タスクID>]");
  const id = pos[0];
  checkTaskOptions(opts);
  let goal = opts.goal;
  if (goal === undefined) {
    const md = readTaskMarkdown(root, teamId, id);
    rule(md !== null, `タスクのファイル（${taskFilePath(root, teamId, id)}）が無いので、goal を決められない。先にタスクのファイルを書くか、--goal を付ける`);
    goal = goalOfEditable(root, editablePaths(root, md).paths);
  }
  return updateTeam(root, teamId, (team) => {
    const t = addTask(team, id, opts, goal);
    return { op: "add", task: id, goal, dependsOn: t.dependsOn, ...(t.chain !== undefined ? { chain: t.chain } : {}) };
  });
};

// 割り当ての前の確認（SKILL.md の「割り当てと報告の決まり」の1〜3）。当たれば終了コード2。割り当てるワーカーを返す。
// markdown（タスクのファイルの中身）を渡すと、スキルの呼び出しのタスクを Copilot のワーカーに割り当てないことも確かめる。
function checkAssignable(team, t, workerId, markdown = null) {
  const w = findWorker(team, workerId);
  rule(
    w.session !== COPILOT || markdown === null || skillCallOf(markdown) === null,
    `タスク${t.id}はスキルの呼び出しのタスクなので、Copilotのワーカー${workerId}には割り当てられない（CopilotはClaude Codeのスキルを呼べない）`,
  );
  rule(t.status === "pending" && t.closed !== true, `タスク${t.id}は pending でない（${t.status}${t.closed ? "、closed" : ""}）。既に割り当てているか、終わっている`);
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
  return w;
}

// タスクをワーカーの担当にし、依頼した日時を返す。先に checkAssignable で確かめる。
function writeAssign(t, w) {
  const sentAt = isoNow();
  t.status = "assigned";
  t.worker = w.id;
  w.task = t.id;
  w.status = "working";
  w.lastRequest = { kind: "assign", task: t.id, answered: false, sentAt };
  recordSession(t, w, sentAt);
  return sentAt;
}

// 割り当てた（送り直した）ときのセッションのIDと日時を、タスクに書く。ワーカーの選択が、IDの付け替えに影響されずに過去のタスクと結び付けるため。
// セッションの記録で、ワーカーの今のセッションのIDが分かれば、そちらを書く（/clear のあとは、join のときと違うIDになるため）。
function recordSession(t, w, at) {
  t.sessionId = w.session === COPILOT ? "" : currentSessionId(readSessions(), w);
  t.assignedAt = at;
}

// ワーカーを省いた assign と new --assign auto：割り当てられるワーカー（Copilot を除く）のうち、rankWorkers の一番目を選ぶ。
// 割り当てられるワーカーがいなければ、ワーカーごとの止まった理由を添えて終了コード2で止める。
function chooseWorker(root, teamId, team, t, markdown) {
  const free = [];
  const stops = [];
  for (const w of workersOf(team)) {
    if (w.session === COPILOT) {
      stops.push(`${w.id}：Copilotのワーカーは自動では選ばない`);
      continue;
    }
    try {
      checkAssignable(team, t, w.id);
      free.push(w.id);
    } catch (err) {
      if (!(err instanceof RuleError)) throw err;
      stops.push(`${w.id}：${err.message}`);
    }
  }
  rule(free.length > 0, `タスク${t.id}を割り当てられるワーカーがいない（${stops.join(" / ") || "ワーカーがいない"}）`);
  const ranked = rankWorkers(root, teamId, team, choiceTarget(root, teamId, team, t, markdown), workersOf(team).filter((w) => w.status !== "gone" && w.status !== "invited"));
  const top = ranked.find((r) => free.includes(r.worker));
  const busyBetter = ranked.filter((r) => !r.copilot && !free.includes(r.worker) && r.score > top.score).map(({ worker, score, reason }) => ({ worker, score, reason }));
  return { worker: findWorker(team, top.worker), chosen: { worker: top.worker, score: top.score, reason: top.reason }, ...(busyBetter.length > 0 ? { busyBetter } : {}) };
}
const assignMessage = (root, teamId, taskId) => [`plan-dispatch ${teamId} assign ${taskId}`, taskFilePath(root, teamId, taskId).replace(/\\/gu, "/")];

ops.assign = ({ root, teamId, pos }) => {
  need(pos.length === 1 || pos.length === 2, "assign <タスクID> [<ワーカーID>]");
  const [taskId, workerId] = pos;
  const out = updateTeam(root, teamId, (team) => {
    const t = findTask(team, taskId);
    if (workerId !== undefined) {
      const sentAt = writeAssign(t, checkAssignable(team, t, workerId, readTaskMarkdown(root, teamId, taskId)));
      return { op: "assign", task: taskId, worker: workerId, sentAt };
    }
    const { worker, ...why } = chooseWorker(root, teamId, team, t);
    const sentAt = writeAssign(t, worker);
    return { op: "assign", task: taskId, worker: worker.id, sentAt, ...why };
  });
  out.message = assignMessage(root, teamId, taskId);
  return out;
};

// new の本文のうち、スクリプトが書く節と、必ず要る節。
const WRITTEN_SECTIONS = ["目的", "先に終わる必要があるタスク", "結果"];
const REQUIRED_SECTIONS = ["編集してよいファイル", "完了の条件", "確認の方法"];

// 本文を「## 」の節に分ける。コードブロックの中の行は、見出しとみなさない。最初の見出しより前の文は intro に入れる。
function splitBody(body) {
  const intro = [];
  const sections = [];
  let fence = "";
  for (const line of body.split("\n")) {
    const mark = line.match(/^\s*(`{3,}|~{3,})/u)?.[1];
    const heading = fence === "" ? line.match(/^(#{1,2})\s+(.*?)\s*$/u) : null;
    if (fence === "") fence = mark ?? "";
    else if (mark !== undefined && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = "";
    if (heading !== null) {
      rule(heading[1] === "##", `本文に題名の見出し（${line}）がある。題名は --title で渡し、本文からは消す`);
      sections.push({ name: heading[2], lines: [] });
    } else (sections.at(-1)?.lines ?? intro).push(line);
  }
  const names = sections.map((x) => x.name);
  const written = names.filter((n) => WRITTEN_SECTIONS.includes(n));
  rule(written.length === 0, `本文に、スクリプトが書く節（${written.join("、")}）がある。「目的」の文は最初の見出しより前に書き、先に終わる必要があるタスクは --depends で渡す`);
  const missing = REQUIRED_SECTIONS.filter((n) => !sections.some((x) => x.name === n && x.lines.some((l) => l.trim() !== "")));
  rule(missing.length === 0, `本文に「## 」の節（${missing.join("、")}）が無いか、中身が空`);
  const twice = names.filter((n, i) => names.indexOf(n) !== i);
  rule(twice.length === 0, `本文に同じ名前の節（${twice.join("、")}）が2つ以上ある`);
  return { intro: intro.join("\n").trim(), sections: sections.map((x) => ({ name: x.name, text: x.lines.join("\n").trim() })) };
}

// タスクのファイルの中身。注記と結果の節は、雛形（assets/task.md）から写す。
function taskMarkdown(team, t, { intro, sections }) {
  const template = readFileSync(join(ASSETS, "task.md"), "utf8").replace(/\r\n/gu, "\n");
  const result = template.slice(template.search(/^## 結果$/mu));
  const comment = template.match(/^<!--.*-->$/mu)?.[0] ?? "";
  const depends = t.dependsOn.length === 0 ? "- なし" : t.dependsOn.map((d) => `- \`${d}\`（${findTask(team, d).title}）`).join("\n");
  const blocks = [`# ${t.id}：${t.title}`, comment, "## 目的", `- 問題：${t.problem}\n- 対応方針：${t.approach}`, intro];
  for (const { name, text } of sections) {
    blocks.push(`## ${name}`, text);
    if (name === "編集してよいファイル") blocks.push("## 先に終わる必要があるタスク", depends);
  }
  return `${blocks.filter((b) => b !== "").join("\n\n")}\n\n${result}`;
}

// 次のタスクの番号：team.json のタスクと、tasks/ に残っているファイルの、最も大きい番号の次。
function nextTaskId(root, teamId, team) {
  let files = [];
  try {
    files = readdirSync(join(teamDir(root, teamId), "tasks")).filter((n) => n.endsWith(".md")).map((n) => n.slice(0, -3));
  } catch {
    // tasks/ が無ければ、team.json だけで決める。
  }
  const ids = [...tasksOf(team).map((t) => t.id), ...files];
  return formatId("T", nextNumber(ids, "T"), ids);
}

// 終わっていないタスクのうち、編集してよいファイルが重なるもの。t より先に終わるタスク（直接と間接の dependsOn）は除く。
function findOverlaps(root, teamId, team, t, paths, notices) {
  const before = new Set();
  const queue = [...t.dependsOn];
  while (queue.length > 0) {
    const id = queue.pop();
    if (before.has(id)) continue;
    before.add(id);
    queue.push(...(tasksOf(team).find((x) => x.id === id)?.dependsOn ?? []));
  }
  const found = [];
  for (const other of tasksOf(team)) {
    if (other.id === t.id || isFinished(other) || before.has(other.id)) continue;
    const md = readTaskMarkdown(root, teamId, other.id);
    if (md === null) {
      notices.push(`${other.id}のタスクのファイルを読めないので、編集してよいファイルの重なりを確かめていない`);
      continue;
    }
    const theirs = editablePaths(root, md);
    if (theirs.unparsed.length > 0) notices.push(`${other.id}の編集してよいファイルに、パスを読み取れない行がある（${theirs.unparsed.join(" / ")}）`);
    const files = paths.filter((p) => theirs.paths.some((q) => overlaps(p, q)));
    if (files.length > 0) found.push({ id: other.id, files });
  }
  return found;
}

// Plan のファイル（plan/ の直下の .md。goalOfPaths と同じ）。
const PLAN_FILE = /^plan\/[^/]+\.md$/u;

// t より前の、作業を終えた閉じていない Plan のタスク（goal が planned）のうち、t と同じ Plan のファイルを編集し、t と同じ chain でないもの。
// 続きのタスクに --chain を付け忘れたことを知らせるために使う。Plan のファイルが無ければ空。
function samePlanTasks(root, teamId, team, t, paths) {
  const plans = paths.filter((p) => PLAN_FILE.test(p));
  if (plans.length === 0) return [];
  const tasks = tasksOf(team);
  const found = [];
  for (const x of tasks.slice(0, tasks.indexOf(t))) {
    if (x.status !== "done" || x.closed === true || x.goal !== "planned") continue;
    if (typeof t.chain === "string" && t.chain !== "" && x.chain === t.chain) continue;
    const md = readTaskMarkdown(root, teamId, x.id);
    if (md === null) continue;
    if (editablePaths(root, md).paths.some((q) => plans.some((p) => overlaps(p, q)))) found.push(x);
  }
  return found;
}

// タスクIDの決定、タスクのファイルの作成、tasks[] への追加、割り当て（--assign）を1回で行う。
ops.new = ({ root, teamId, pos, opts }) => {
  need(pos.length === 0, "new --title <題名> --problem <問題> --approach <対応方針> --body <ファイルか-> [--depends T01,T02] [--goal planned|implemented|merged] [--chain <タスクID>] [--assign <ワーカーIDかauto>] [--overlap-ok]");
  checkTaskOptions(opts);
  need(opts.body, "本文（--body）が無い");
  need(opts.assign !== "", "--assign が空");
  const body = splitBody(readInput(opts.body, "本文（--body）"));
  const notices = [];
  const { paths, unparsed } = editablePaths(root, `## 編集してよいファイル\n${body.sections.find((x) => x.name === "編集してよいファイル").text}`);
  if (unparsed.length > 0) notices.push(`編集してよいファイルに、パスを読み取れない行がある（${unparsed.join(" / ")}）`);
  const goal = opts.goal ?? goalOfEditable(root, paths);
  return createTask(root, teamId, opts, body, { paths, goal, notices, op: "new" });
};

// new と delegate の共通部分：タスクのファイルを書き、tasks[] に足し、割り当てる。
// wait が true なら、--assign auto で割り当てられるワーカーがいないときに、止めずに未割り当てで作り、理由を waiting に出す。
function createTask(root, teamId, opts, body, { paths, goal, notices, op, wait = false }) {
  let file = null;
  const undo = () => {
    if (file !== null) rmSync(file, { force: true });
  };
  let id;
  const out = updateTeam(
    root,
    teamId,
    (team) => {
      id = nextTaskId(root, teamId, team);
      const t = addTask(team, id, opts, goal);
      const same = findOverlaps(root, teamId, team, t, paths, notices);
      const text = same.map((x) => `${x.id}：${x.files.join("、")}`).join(" / ");
      rule(same.length === 0 || opts["overlap-ok"] === true, `編集してよいファイルが、終わっていないタスクと重なる（${text}）。--depends でそのタスクのあとに並べるか、同じファイルの別の箇所で支障が無いときだけ --overlap-ok を付ける`);
      if (same.length > 0) notices.push(`終わっていないタスクと重なる編集してよいファイルがある（${text}）`);
      if (opts.chain === undefined) {
        const plans = samePlanTasks(root, teamId, team, t, paths);
        if (plans.length > 0) {
          const x = plans[0];
          notices.push(`作業を終えたPlanのタスク（${plans.map((y) => y.id).join("、")}）と同じPlanのファイルを編集する。そのPlanの続きのタスクなら、chain ${x.chain ?? x.id} ${id} で一連のタスクに結び付ける`);
        }
      }
      const markdown = taskMarkdown(team, t, body);
      let auto = null;
      let waiting = null;
      if (opts.assign === "auto") {
        try {
          auto = chooseWorker(root, teamId, team, t, markdown);
        } catch (err) {
          if (!wait || !(err instanceof RuleError)) throw err;
          waiting = err.message;
        }
      }
      const w = auto !== null ? auto.worker : opts.assign !== undefined && opts.assign !== "auto" ? checkAssignable(team, t, opts.assign, markdown) : null;
      const path = taskFilePath(root, teamId, id);
      mkdirSync(dirname(path), { recursive: true });
      try {
        writeFileSync(path, markdown, { flag: "wx" });
      } catch (err) {
        if (err?.code !== "EEXIST") rmSync(path, { force: true });
        throw err;
      }
      file = path;
      // 依頼した日時は、タスクのファイルを書いたあとにする（突き合わせのスクリプトが、ファイルの更新日時と比べるため）。
      if (w !== null) writeAssign(t, w);
      return { op, task: id, file: path.replace(/\\/gu, "/"), goal, dependsOn: t.dependsOn, worker: t.worker, ...(auto !== null ? { chosen: auto.chosen, ...(auto.busyBetter ? { busyBetter: auto.busyBetter } : {}) } : {}), ...(waiting !== null ? { waiting } : {}), ...(t.chain !== undefined ? { chain: t.chain } : {}), ...noticeOf(notices) };
    },
    undo,
  );
  if (out.worker !== "") out.message = assignMessage(root, teamId, id);
  return out;
}

// ---- delegate：リーダーのタブで呼ばれたスキルの委任 ----

// スキルごとの、編集してよいファイル。plan は引数の中の Plan のファイル（plan/ の直下の .md）。決められなければ null。
// 表に無いスキルは、編集してよいファイルを書かない（範囲の外の変更は、完了の確認で見つける）。
const SKILL_FILES = {
  "plan-review": (plan) => (plan === null ? null : [plan, `plan/.reviews/${basename(plan, ".md")}/`]),
  "plan-create": () => ["plan/"],
  "readme-writing": () => ["README.md", "docs/"],
};

// 引数の語のうち、作業ディレクトリから見て存在する相対パスを、ルートからのパスに直す。ワーカーの作業ディレクトリでも同じファイルを指すようにするため。
// 語の区切り（空白）と、ほかの語は変えない。引用符で囲んだ語は、引用符の中を見る。
function rootArgs(root, args) {
  return args.replace(/(["']?)([^\s"']+)\1/gu, (whole, q, word) => {
    if (isAbsolute(word) || word.startsWith("-") || !existsSync(resolve(word))) return whole;
    const rel = toRelative(root, resolve(word));
    return rel === null ? whole : `${q}${rel}${q}`;
  });
}

// スキルの呼び出しのタスクの goal。Plan だけを書くスキルは、書くパスがすべて gitの管理外なら planned、ほかは merged。
// ほかは、編集してよいファイルから goalOfPaths で決め、決められなければ merged。--goal があればそれを使う。
function skillGoal(root, name, paths, opts) {
  if (opts.goal !== undefined) return opts.goal;
  if (paths.length === 0) return "merged";
  if (name === "plan-review" || name === "plan-create") {
    const ignored = paths.map((p) => isIgnored(root, p));
    rule(!ignored.includes(null), "git check-ignore を実行できないので、goal を決められない。--goal を付ける");
    return ignored.every(Boolean) ? "planned" : "merged";
  }
  return goalOfPaths(root, paths) ?? "merged";
}

ops.delegate = ({ root, teamId, pos, opts }) => {
  need(pos.length === 0, "delegate --skill <呼び出し名> [--args <引数>] [--assign <ワーカーID>] [--depends T01,T02] [--goal planned|implemented|merged] [--overlap-ok]");
  need(typeof opts.skill === "string" && /^\/?[^\s/]\S*$/u.test(opts.skill), "--skill に、利用者が打った呼び出し名（/ngram:plan-review など）を渡す");
  need(opts.assign !== "" && opts.assign !== "auto", "--assign には、ワーカーIDを渡す（省くと自動で選ぶ）");
  need(opts.goal === undefined || GOALS.includes(opts.goal), `--goal は ${GOALS.join("、")} のどれか`);
  const command = opts.skill.replace(/^\//u, "");
  const name = skillNameOf(command);
  rule(!KEEP_SKILLS.includes(name), `スキル${name}は委任しない（plan-dispatch の SKILL.md の「リーダーのタブで呼ばれたスキル」）。リーダーのタブで、そのスキルの手順に従う`);
  const raw = (opts.args ?? "").trim();
  rule(!/[\r\n]/u.test(raw), "--args は1行で渡す");
  rule(!raw.includes("```"), "--args に ``` があると、タスクのファイルのコードブロックが壊れる。利用者に、リーダーのタブで実行するかを確かめる");
  const args = rootArgs(root, raw);
  const notices = [];
  if (args !== raw) notices.push(`引数のパスを、ルートからのパスに直した（${args}）`);
  const words = args.split(/\s+/u).filter(Boolean).map((w) => w.replace(/^["']|["']$/gu, ""));
  const plan = words.find((w) => PLAN_FILE.test(w)) ?? null;
  const files = SKILL_FILES[name]?.(plan) ?? null;
  if (files === null) notices.push(`スキル${name}の編集してよいファイルは決めていない。範囲の外の変更は、完了の確認で見つける`);
  const line = args === "" ? `/${command}` : `/${command} ${args}`;
  const first = words[0] === undefined ? "" : basename(words[0]).replace(/\.md$/u, "");
  const body = {
    intro: "利用者がリーダーのタブで呼んだスキルを、ワーカーのタブで実行する。modが入っていれば、modが次の行のコマンドを起動する。modが無ければ、`worker.md`の「スキルの呼び出しのタスク」に従う。",
    sections: [
      { name: "スキルの呼び出し", text: ["```text", line, "```"].join("\n") },
      {
        name: "編集してよいファイル",
        text: files === null ? "このスキルの編集するファイルは、スクリプトの表に無いので決めていない。スキルの手順に従い、変えたファイルを結果の節にすべて書く。" : files.map((p) => `- \`${p}\``).join("\n"),
      },
      { name: "完了の条件", text: "- スキルの手順を終えている" },
      { name: "確認の方法", text: "- スキルの手順の中の確認" },
    ],
  };
  const paths = files === null ? [] : editablePaths(root, `## 編集してよいファイル\n${body.sections[1].text}`).paths;
  const goal = skillGoal(root, name, paths, opts);
  const task = {
    title: cut(first === "" ? name : `${name}：${first}`, TITLE_MAX),
    problem: cut(`リーダーのタブで/${command}が呼ばれた`, PROBLEM_MAX),
    approach: cut(`ワーカーで/${command}を実行する`, APPROACH_MAX),
    depends: opts.depends,
    "overlap-ok": opts["overlap-ok"],
    assign: opts.assign ?? "auto",
  };
  return createTask(root, teamId, task, body, { paths, goal, notices, op: "delegate", wait: opts.assign === undefined });
};

function report(kind) {
  return ({ root, teamId, pos }) => {
    need(pos.length === 2, `${kind} <タスクID> <一言>`);
    const [taskId, word] = pos;
    need(word !== "", "一言が空");
    const out = updateTeam(root, teamId, (team) => {
      const t = findTask(team, taskId);
      rule(isActiveTask(t), `タスク${taskId}は担当中でない（${t.status}${t.closed ? "、closed" : ""}）。届いたことを利用者に示し、扱いを尋ねる`);
      checkNote(word);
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
  const notice = [];
  if (opts.goal === undefined) {
    const md = readTaskMarkdown(root, teamId, taskId);
    rule(md !== null, `タスクのファイル（${taskFilePath(root, teamId, taskId)}）を読めない`);
    const { paths, unparsed } = changedPaths(root, md);
    const inside = paths.filter((p) => !isAbsolute(p));
    suggested = inside.length === 0 ? "none" : goalOfPaths(root, inside);
    if (suggested === null) notice.push("git check-ignore を実行できないので、goal を確かめなかった");
    if (unparsed.length > 0) notice.push(`変えたファイルのうち、パスを読み取れない行がある（${unparsed.join(" / ")}）`);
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
    if (goal !== before) notice.push(`goal を${before}から${goal}に書き直した`);
    t.goal = goal;
    if (goal !== "planned" && (t.delivery ?? "planned") === "planned") t.delivery = "implemented";
    if (t.delivery === undefined) t.delivery = "planned";
    return { op: "check", task: taskId, goal, delivery: t.delivery, ...noticeOf(notice) };
  });
};

// ---- コミットとPRのファイルからのタスクの選定（commit --from-git、pr --gh） ----

const TASK_ID = /^T\d+$/u;

// git を root で実行し、標準出力を返す。失敗したら、git の誤りを添えて例外を投げる（終了コード1）。
function git(root, args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8", shell: false, maxBuffer: 1 << 28 });
  if (r.error || r.status !== 0) throw new Error(`git ${args.join(" ")} が失敗した（${(r.stderr || r.error?.message || "").trim()}）`);
  return r.stdout;
}

// コミットか範囲（<前>..<後>）が変えたファイル。名前を変えたファイルは、前と後の両方の名前を入れ、renamed に前と後の組を入れる。
// commits には、コミットごとの sha、件名（subject）、変えたファイルを入れる。
function commitFiles(root, spec) {
  need(!spec.startsWith("-"), `コミットか範囲（${spec}）を - で始めない`);
  const range = spec.includes("..");
  const tokens = git(root, ["log", "--name-status", "-M", "-z", "--format=%x01%H%x09%s", ...(range ? [] : ["-1"]), spec, "--"]).split("\0").filter((x) => x !== "");
  const files = [];
  const renamed = [];
  const commits = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i].replace(/^\n+/u, "");
    if (token.startsWith("\x01")) {
      const [sha, ...subject] = token.slice(1).split("\t");
      commits.push({ sha, subject: subject.join("\t"), files: [] });
      continue;
    }
    if (!/^[ACDMRTUXB]\d*$/u.test(token)) continue;
    const n = /^[RC]/u.test(token) ? 2 : 1;
    const paths = tokens.slice(i + 1, i + 1 + n);
    for (const p of paths) {
      if (!files.includes(p)) files.push(p);
      commits.at(-1)?.files.push(p);
    }
    if (/^R/u.test(token) && paths.length === 2) renamed.push(paths);
    i += n;
  }
  return { files, renamed, commits };
}

// git の参照（ブランチ、リモートのブランチ、タグ）のうち、sha のコミットを含むものの数。sha が無いか、読めなければ null。
function refsContaining(root, sha) {
  try {
    return git(root, ["for-each-ref", "--contains", sha, "--format=%(refname)"]).split("\n").filter((x) => x !== "").length;
  } catch {
    return null;
  }
}

// git status で、変更が残っているファイル（未追跡を含む。管理外は含まない）。
function dirtyFiles(root) {
  const tokens = git(root, ["status", "--porcelain", "-z", "--untracked-files=all"]).split("\0");
  const files = [];
  for (let i = 0; i < tokens.length; i++) {
    const e = tokens[i];
    if (e.length < 4) continue;
    files.push(e.slice(3));
    if (/[RC]/u.test(e.slice(0, 2))) files.push(tokens[++i]);
  }
  return files;
}

// 選定の対象のタスクの、比べるファイル（変えたファイルのうち、ルートの中で、plan/.dispatch/ の下でなく、gitの管理外でないもの）。
// 比べるファイルが無ければ、paths を空にし、reason に理由を書く。
function comparablePaths(root, teamId, t) {
  const md = readTaskMarkdown(root, teamId, t.id);
  if (md === null) return { paths: [], reason: "タスクのファイルを読めない" };
  const { paths, unparsed, none } = changedPaths(root, md);
  const inside = paths.filter((p) => p !== "." && !isAbsolute(p) && !isDispatchPath(p) && isIgnored(root, p) !== true);
  if (inside.length > 0) return { paths: inside };
  const outside = paths.filter((p) => isAbsolute(p));
  const reason =
    unparsed.length > 0
      ? `変えたファイルを読み取れない（${unparsed.join(" / ")}）`
      : none
        ? "変えたファイルが「なし」"
        : outside.length > 0
          ? `変えたファイルが、ルートの外（worktree など）のパスで書かれている（${outside[0]}）`
          : paths.length > 0
            ? "変えたファイルが、gitの管理外かチームのファイルだけ"
            : "変えたファイルが書かれていない";
  return { paths: [], reason };
}

// files（コミットかPRのファイル）と、対象のタスクの比べるファイルを比べる。
// whole が true なら、比べるファイルがすべて files に入るタスクを選び、一部だけのタスクを partial に出す（PR）。
// whole が false なら、files に1つ以上入り、dirty（git status に残る）に1つも重ならないタスクを選び、重なるタスクを partial に出す（コミット）。
function selectTasks(root, teamId, candidates, files, { whole, dirty = [], renamed = [] }) {
  const out = { tasks: [], partial: [], unparsed: [], unmatched: [] };
  const used = [];
  for (const t of candidates) {
    const { paths, reason } = comparablePaths(root, teamId, t);
    if (paths.length === 0) {
      out.unparsed.push({ task: t.id, reason });
      continue;
    }
    const inFiles = paths.filter((p) => files.some((f) => covers(p, f)));
    if (inFiles.length === 0) continue;
    used.push(...paths);
    if (whole) {
      const missing = paths.filter((p) => !inFiles.includes(p));
      if (missing.length > 0) out.partial.push({ task: t.id, missing });
      else out.tasks.push(t.id);
    } else {
      const remaining = paths.filter((p) => dirty.some((d) => overlaps(p, d)));
      if (remaining.length > 0) out.partial.push({ task: t.id, remaining });
      else out.tasks.push(t.id);
    }
  }
  // 名前を変えたファイルは、前か後の名前がタスクのファイルに入れば、両方の名前を当てはまったものとする。
  const matched = (f) => used.some((p) => covers(p, f));
  const partner = (f) => renamed.filter((pair) => pair.includes(f)).flat().filter((x) => x !== f);
  out.unmatched = files.filter((f) => !isDispatchPath(f) && !matched(f) && !partner(f).some(matched));
  return out;
}

const isOpenTask = (t) => t.closed !== true && (t.goal ?? "merged") === "merged";

// commit --from-git [<コミットか範囲>]：コミットに入った、作業を終えた実装済みのタスクを committed にし、タスクのファイルを変えたコミットを commits に足す。
function commitFromGit({ root, teamId, pos }) {
  need(pos.length <= 1 && !pos.some((p) => TASK_ID.test(p)), "commit --from-git [<コミットか範囲>]（タスクIDと一緒には受け付けない）");
  const spec = pos[0] ?? "HEAD";
  const { files, renamed, commits } = commitFiles(root, spec);
  const dirty = dirtyFiles(root);
  return updateTeam(root, teamId, (team) => {
    const candidates = tasksOf(team).filter((t) => t.status === "done" && t.delivery === "implemented" && isOpenTask(t));
    const out = selectTasks(root, teamId, candidates, files, { whole: false, dirty, renamed });
    rule(out.tasks.length > 0, `${spec} に入ったタスクが無い。${JSON.stringify({ partial: out.partial, unparsed: out.unparsed, unmatched: out.unmatched })}`);
    for (const id of out.tasks) {
      const t = findTask(team, id);
      t.delivery = "committed";
      // タスクのファイルを変えたコミットを記録する（pr --gh が、PRのコミットと比べる）。名前の変更は、前か後の名前で当てはめる。
      const { paths } = comparablePaths(root, teamId, t);
      const touches = (c) => c.files.some((f) => paths.some((p) => covers(p, f)) || renamed.some((pair) => pair.includes(f) && pair.some((x) => paths.some((p) => covers(p, x)))));
      const known = recordedCommits(t);
      const added = commits.filter(touches).filter((c) => !known.some((k) => k.sha === c.sha));
      if (known.length + added.length > 0) t.commits = [...known, ...added.map(({ sha, subject }) => ({ sha, subject }))];
    }
    return { op: "commit", from: spec, ...out };
  });
}

const recordedCommits = (t) => (Array.isArray(t.commits) ? t.commits.filter((c) => typeof c?.sha === "string" && c.sha !== "") : []);

// pr --gh で、変えたファイルがすべてPRに入るタスク（ids）を、PRのコミットと比べて分ける。
// - コミットの記録があるタスク：sha か件名がPRのコミットにあれば選ぶ（件名は、PRの前の amend と rebase で sha が変わったとき）。
//   どちらも無く、記録したコミットをほかの参照（ブランチなど）が含めば excluded（ほかのブランチのタスク）、どの参照にも無ければ undecided（amend か rebase のおそれ）
// - コミットの記録が無いタスク：同じファイルを変えたほかの候補が無ければ選び、あれば undecided
function splitByCommits(root, teamId, team, ids, candidates, commits) {
  const out = { tasks: [], undecided: [], excluded: [] };
  const pathsOf = new Map(candidates.map((t) => [t.id, comparablePaths(root, teamId, t).paths]));
  for (const id of ids) {
    const t = findTask(team, id);
    const known = recordedCommits(t);
    if (known.length > 0) {
      if (known.some((k) => commits.some((c) => c.sha === k.sha))) out.tasks.push(id);
      else if (known.some((k) => k.subject !== "" && commits.some((c) => c.subject === k.subject))) out.tasks.push(id);
      else if (known.every((k) => (refsContaining(root, k.sha) ?? 0) > 0)) out.excluded.push({ task: id, reason: `記録したコミット（${known[0].sha.slice(0, 7)}）が、PRに無く、ほかのブランチにある` });
      else out.undecided.push({ task: id, reason: `記録したコミット（${known[0].sha.slice(0, 7)}）が、PRに無く、どのブランチにも無い（amend か rebase のおそれ）` });
      continue;
    }
    const mine = pathsOf.get(id) ?? [];
    const others = candidates.filter((o) => o.id !== id && (pathsOf.get(o.id) ?? []).some((p) => mine.some((m) => overlaps(m, p)))).map((o) => o.id);
    if (others.length === 0) out.tasks.push(id);
    else out.undecided.push({ task: id, reason: `コミットの記録が無く、同じファイルを変えたタスク（${others.join("、")}）と見分けられない` });
  }
  return out;
}

// pr <PRの番号> --gh：PRのファイルに、変えたファイルがすべて入る、コミット済みでPRの無いタスクのうち、PRに入ったと決められるタスクに、PRの番号を足す。
function prFromGh({ root, teamId, pos }) {
  need(pos.length === 1 && /^\d+$/u.test(pos[0]) && Number(pos[0]) > 0, "pr <PRの番号> --gh（タスクIDと一緒には受け付けない）");
  const n = Number(pos[0]);
  const files = prFiles(n, root);
  const commits = files === null ? null : prCommits(n, root);
  if (files === null || commits === null) throw new Error(`PR #${n} のファイルかコミットを gh で読めない（gh が無い、ログインしていない、ネットワークにつながらない、PRが無いなど）。何も書いていない`);
  return updateTeam(root, teamId, (team) => {
    const candidates = tasksOf(team).filter((t) => t.delivery === "committed" && validPrs(t).length === 0 && isOpenTask(t));
    const { tasks: whole, ...rest } = selectTasks(root, teamId, candidates, files, { whole: true });
    const split = splitByCommits(root, teamId, team, whole, candidates, commits);
    const out = { ...split, ...rest };
    rule(out.tasks.length > 0, `PR #${n} に入ったと決められるタスクが無い。${JSON.stringify({ undecided: out.undecided, excluded: out.excluded, partial: out.partial, unparsed: out.unparsed, unmatched: out.unmatched })}`);
    for (const id of out.tasks) {
      const t = findTask(team, id);
      t.prs = [...validPrs(t), n];
    }
    return { op: "pr", pr: n, ...out };
  });
}

ops.commit = ({ root, teamId, pos, opts }) => {
  if (opts["from-git"]) return commitFromGit({ root, teamId, pos });
  need(pos.length >= 1, "commit <タスクID>... か commit --from-git [<コミットか範囲>]");
  return updateTeam(root, teamId, (team) => {
    for (const id of pos) {
      const t = findTask(team, id);
      rule(t.status === "done", `タスク${id}は done でない（${t.status}）`);
    }
    for (const id of pos) findTask(team, id).delivery = "committed";
    return { op: "commit", tasks: pos };
  });
};

ops.pr = ({ root, teamId, pos, opts }) => {
  if (opts.gh) return prFromGh({ root, teamId, pos });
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

// マージを記録する（delivery を merged にし、doneAt を書き、一連のタスクを閉じる）。出力の doneAt と chains を返す。
function recordMerged(team, ids) {
  const at = isoNow();
  for (const id of ids) Object.assign(findTask(team, id), { delivery: "merged", doneAt: at });
  const chains = [...new Set(ids.map((id) => findTask(team, id).chain).filter((c) => typeof c === "string" && c !== ""))]
    .map((c) => closeChain(team, c, at))
    .filter((r) => r !== null);
  return { doneAt: at, ...(chains.length > 0 ? { chains } : {}) };
}

const validPrs = (t) => (Array.isArray(t.prs) ? t.prs.filter((n) => Number.isInteger(n) && n > 0) : []);

ops.merged = ({ root, teamId, pos, opts }) => {
  if (opts.gh) return mergedFromGh({ root, teamId, pos, opts });
  need((pos.length >= 1) !== (opts.pr !== undefined), "merged <タスクID>... か merged --pr <PRの番号> か merged --gh");
  need(opts.pr === undefined || (/^\d+$/u.test(opts.pr) && Number(opts.pr) > 0), "--pr はPRの番号");
  return updateTeam(root, teamId, (team) => {
    const ids = opts.pr !== undefined ? tasksOf(team).filter((t) => Array.isArray(t.prs) && t.prs.includes(Number(opts.pr))).map((t) => t.id) : pos;
    rule(ids.length > 0, `PR #${opts.pr} のタスクが無い`);
    for (const id of ids) findTask(team, id);
    return { op: "merged", tasks: ids, ...recordMerged(team, ids) };
  });
};

// merged --gh：delivery が committed で prs のあるタスクの PR の状態を gh で読み、PR がすべて MERGED のタスクを記録する。
// マージされずに閉じられた PR のあるタスクは closed に、開いている PR のあるタスクは open に出し、書かない。
// どれかの PR の状態を読めなければ、何も書かずに終了コード1（一部だけを記録すると、残りを見落とすため）。
function mergedFromGh({ root, teamId, pos, opts }) {
  need(pos.length === 0 && opts.pr === undefined, "merged --gh は、タスクIDと --pr を一緒に受け付けない");
  const targets = (team) => tasksOf(team).filter((t) => t.delivery === "committed" && validPrs(t).length > 0);
  // gh はロックの外で読む（ネットワークを待つ間、team.json を書けなくしないため）。
  const states = new Map();
  for (const n of new Set(targets(readTeam(root, teamId)).flatMap(validPrs))) {
    const s = prState(n, root);
    if (s === null) throw new Error(`PR #${n} の状態を gh で読めない（gh が無い、ログインしていない、ネットワークにつながらないなど）。何も書いていない`);
    states.set(n, s);
  }
  return updateTeam(root, teamId, (team) => {
    const out = { op: "merged", tasks: [], closed: [], open: [] };
    for (const t of targets(team)) {
      const prs = validPrs(t);
      // ロックの外で読んだあとに足された PR は、状態が分からないので、まだ開いているものとして扱う。
      const closed = prs.filter((n) => states.get(n) === "CLOSED");
      if (closed.length > 0) out.closed.push({ task: t.id, prs: closed });
      else if (prs.every((n) => states.get(n) === "MERGED")) out.tasks.push(t.id);
      else out.open.push({ task: t.id, prs: prs.filter((n) => states.get(n) !== "MERGED") });
    }
    return out.tasks.length > 0 ? { ...out, ...recordMerged(team, out.tasks) } : out;
  });
}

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
        t.note = cut(`PR #${n}を閉じた（未マージ）`, WRITTEN_NOTE_MAX);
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
    // 指定したタスクごとに、作業を終えた前のタスクを dependsOn に足す。tasks[] の順に足すので、前のタスクから決まる。
    const depends = [];
    for (const t of tasksOf(team).filter((x) => ids.includes(x.id))) {
      const before = linkChain(team, t);
      if (before !== null) depends.push({ task: t.id, dependsOn: before });
    }
    const members = tasksOf(team).filter((t) => t.chain === chain).map((t) => t.id);
    const r = closeChain(team, chain, isoNow());
    return { op: "chain", chain, tasks: members, depends, closed: r?.closed ?? [], waiting: r?.waiting ?? [] };
  });
};

// 作ったあとのタスクに、先に終わる必要があるタスクを足す。結果の一部（範囲の外の作業）を別のタスクにしたときに使う。足すだけで、消さない。
ops.depends = ({ root, teamId, pos }) => {
  need(pos.length >= 2, "depends <タスクID> <先のタスクID>...");
  const [id, ...priorIds] = pos;
  return updateTeam(root, teamId, (team) => {
    const t = findTask(team, id);
    for (const b of priorIds) findTask(team, b);
    const added = priorIds.filter((b) => addDepends(team, t, b));
    return { op: "depends", task: id, dependsOn: t.dependsOn, added };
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
      // ペインの1行に収めるため、note は切り詰める。理由の全文は ToDo の summary に残る。
      t.note = cut(`${HOLD_PREFIX}${opts.hold}`, WRITTEN_NOTE_MAX);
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

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const ASSETS = join(SCRIPTS, "..", "assets");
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
      // ワーカーは Skill を読み込まず、置き場所を知らないので、報告の検査のスクリプトを、worker.md と同じ時点の組で置く。
      for (const name of ["worker_report.mjs", "team_file.mjs"]) copyFileSync(join(SCRIPTS, name), join(dir, name));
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
      ...noticeOf(notices),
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
