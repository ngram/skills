// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ngram
//
// plan-dispatch のスクリプト（team_check.mjs、team_update.mjs、team_report.mjs、team_review.mjs、worker_report.mjs）が共有する、チームのファイルの読み書きと判定。
// worker_report.mjs は、team_update.mjs の create が、このファイルと一緒にチームのディレクトリへコピーする。そのため、ほかのファイルを読み込まない。
// 依存パッケージは無く、Node.js 18 以降の標準機能だけで動く。
//
// - 読み込み：readTeam、readTodo、tasksOf、workersOf、asksOf、summaryLines、readTaskFile、listReports
// - タスクのファイルのパスの読み取り：toRelative、bulletsOf、pathsOfBullet、readPaths、editablePaths、changedPaths、covers、overlaps
// - 書き込み：withLock、writeJsonAtomic（読むだけのスクリプトは、この2つを読み込まない）。Windows の一時的なエラーの取り直し：retryTransient
// - 判定：isActiveTask、activeTasksOf、isOpenAsk
// - 書き方：workerLabel、taskRef、copilotLegend（報告の書き方の決まり。mod の register.tsx にも同じ書き方がある）
// - 番号付け：nextNumber、formatId、formatWorkerId、freeWorkerIds
// - GitHub：prState、prFiles、prCommits（gh pr view で読むだけ）
// - ワーカーの選択：readSessions、currentSessionId、compactTimes、choiceTarget、rankWorkers、isFreeWorker（読むだけ）
//
// team.json の値（進捗のペイン（mod）も読むので、キーの名前を変えない）：
// - version：1
// - teamId：チームID
// - teamLetter：チームの文字（A など）
// - status：active（進行中）、done（完了）、stopped（中止）
// - plan：Planのファイルのパス（タスクの説明から始めたときは空）
// - leader、leaderRef、leaderSessionId：リーダーのセッション名、参照（ListAgents の名前の後ろの [ ] の中の値）、
//   セッションのID（環境変数 CLAUDE_CODE_SESSION_ID の値。無ければ空）。ペインは、セッションのIDでこのタブのチームを見分ける
// - invokedAs：リーダーが呼ばれた名前（/plan-dispatch:plan-dispatch など）
// - maxAgents：セッションの数の上限
// - sessionsAtStart：チームを作った時点の ListAgents のセッション名の一覧
// - baselineStatus：チームを作った時点の git status --porcelain の行（gitのリポジトリでなければ空）
// - workers[]：
//   - id（WA01 など）、session（セッション名。Copilot のワーカーは copilot）、ref（参照）、sessionId（join のメッセージの2行目の値。無ければ空）
//   - status：invited、working、idle、gone
//   - task：担当中のタスクID（tasks[] の写し）
//   - lastRequest：最後の依頼。kind（invite、assign、answer）、task、answered（応える報告を受けたか）、sentAt（assign と answer を送った日時）
//   - copilotSession：Copilot のセッションのID（Copilot のワーカーだけ）
// - tasks[]：
//   - id（T01 など）、title（18文字以内）、status（pending、assigned、done、blocked）、worker、dependsOn
//   - note：ワーカーの最後の報告の一言（20文字以内）。保留と、PRを閉じたときは、スクリプトが34文字以内で書く
//   - problem（38文字以内）、approach（30文字以内）：問題と対応方針。1行で書く
//   - delivery：実装状況。planned、implemented、committed、merged
//   - goal：最後の段階。planned、implemented、merged。無ければ merged とする
//   - prs、closedPrs：変更を含むPRの番号と、マージされずに閉じられたPRの番号
//   - commits：commit --from-git で記録した、タスクのファイルを変えたコミット（sha、subject）。pr --gh が、PRのコミットと比べる。commit <タスクID> で記録したタスクには無い
//   - chain：一連のタスクの最初のタスクのID（最初のタスクにも書く）
//   - closed：true なら、マージで終わらないタスクを Done に移す
//   - doneAt：Done に移した日時。既に書いてあれば書き直さない。Done に移したタスクも消さない
//   - sessionId、assignedAt：最後に割り当てた（送り直した）ときの、ワーカーのセッションのIDと日時。Copilot のワーカーは sessionId を空にする。
//     ワーカーの選択が、ワーカーIDではなくこの値で、過去のタスクと今のセッションを結び付ける。今までの team.json には無い
// - asks[]：id（Q01 など）、task（タスクIDか空）、text、askedAt、answer（答えるまで空）、answeredAt、heldAs（保留にしたときの ToDo のID）。答え済みの事項も消さない
// - updatedAt：最後に書いた日時（ISO 8601）
//
// todo.json の値の説明は、plan-dispatch/SKILL.md の「ToDoの管理」にある。

import { spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";

// ---- 場所 ----

export const dispatchDir = (root) => join(root, "plan", ".dispatch");
export const teamDir = (root, teamId) => join(dispatchDir(root), teamId);
export const teamPath = (root, teamId) => join(teamDir(root, teamId), "team.json");
// ToDo（ルートに1つ）。保留にした判断待ちの事項とタスクも、from 付きの ToDo としてここに入る。
export const todoPath = (root) => join(dispatchDir(root), "todo.json");
export const reportsDir = (root, teamId) => join(teamDir(root, teamId), "reports");

// 今の日時（UTC の ISO 8601、末尾が Z）。sentAt、doneAt などに書く。
export const isoNow = () => new Date().toISOString();

// ワーカーの報告の一言（メッセージの2行目）と、結果の要約の上限。worker.md の決まりと同じ値にする。
export const NOTE_MAX = 20;
export const SUMMARY_MAX = 3;

// 文字数（サロゲートペアを1文字と数える）。
export const len = (s) => [...(s ?? "")].length;

// ---- 番号付け ----

// 接頭辞（T、TD、WA など）に続く番号の、最大の番号の次。
export const nextNumber = (ids, prefix) =>
  ids.reduce((max, id) => {
    const m = String(id).match(new RegExp(`^${prefix}(\\d+)$`, "u"));
    return m ? Math.max(max, Number(m[1])) : max;
  }, 0) + 1;
// IDの書き方。番号は2桁に0で埋め、番号が100以上か、既に3桁以上のIDがあれば3桁にする。
export const formatId = (prefix, n, existing) => {
  const width = n >= 100 || existing.some((id) => new RegExp(`^${prefix}\\d{3,}$`, "u").test(id)) ? 3 : 2;
  return `${prefix}${String(n).padStart(width, "0")}`;
};
// ワーカーIDの書き方。上限（maxAgents）が100以上のチームでは、番号を3桁にする。それ以外は formatId と同じ。
export const formatWorkerId = (team, prefix, n, existing) =>
  Number.isInteger(team?.maxAgents) && team.maxAgents >= 100 ? `${prefix}${String(n).padStart(Math.max(3, String(n).length), "0")}` : formatId(prefix, n, existing);

// 新しいタブに振るワーカーIDを、count 個まで返す。gone のワーカー（Copilot を除く）のIDを番号の小さい順に使い直し、
// 足りなければ、workers[] のIDの最大の番号の次から振る。except のIDは使わない。
export function freeWorkerIds(team, count, except = []) {
  const prefix = `W${team.teamLetter ?? "A"}`;
  const workers = workersOf(team);
  const ids = workers.map((w) => w.id);
  const skip = new Set(except);
  const num = (id) => Number(id.slice(prefix.length));
  const out = workers
    .filter((w) => w.status === "gone" && w.session !== "copilot" && new RegExp(`^${prefix}\\d+$`, "u").test(w.id) && !skip.has(w.id))
    .map((w) => w.id)
    .sort((a, b) => num(a) - num(b))
    .slice(0, count);
  const known = [...ids, ...except];
  while (out.length < count) {
    const id = formatWorkerId(team, prefix, nextNumber(known, prefix), known);
    known.push(id);
    if (!skip.has(id)) out.push(id);
  }
  return out;
}

// ---- 読み込み ----

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Windows で、ほかのプロセスが開いているか、削除やリネームの途中のファイルを扱うと出る、一時的なエラーの種類。
// 削除の途中のファイルを開くと EPERM、共有の違反は EBUSY になる。EACCES も、同じ状況で出ることがあるので含める。
export const TRANSIENT_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
export const RENAME_TRIES = 10;
export const RENAME_WAIT_MS = 100;

// fn を実行し、一時的なエラー（TRANSIENT_CODES）なら waitMs ごとに tries 回まで試す。ほかのエラーと、最後のエラーはそのまま投げる。
export function retryTransient(fn, { tries = RENAME_TRIES, waitMs = RENAME_WAIT_MS } = {}) {
  for (let i = 1; ; i++) {
    try {
      return fn();
    } catch (err) {
      if (!TRANSIENT_CODES.has(err?.code) || i >= tries) throw err;
      sleep(waitMs);
    }
  }
}

// JSON のファイルを読む。読めないか、オブジェクトでなければ例外を投げる（メッセージにパスを含める）。
// Windows で、ほかのプロセスがリネームで置き換えている途中のファイルを開くと、一時的に EPERM などになるので、取り直す。
function readJsonObject(path) {
  let data;
  try {
    data = JSON.parse(retryTransient(() => readFileSync(path, "utf8")));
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

// ---- タスクのファイルのパスの読み取り ----

// パスの書き方（絶対パス、バッククォート）を、ルートからの相対パス（/ 区切り）にする。ルート自身か、ルートの外なら null。
export function toRelative(root, raw) {
  const p = raw.replace(/`/gu, "").trim();
  if (p === "" || /^~[\\/]/u.test(p)) return null;
  const abs = isAbsolute(p) ? p : resolve(root, p);
  const rel = relative(resolve(root), abs).replace(/\\/gu, "/");
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
  return rel;
}

// Markdown の節（見出しの行の正規表現）の箇条書きの行（記号を除いたもの）。within を渡すと、その「## 」の節の中だけを探す。
export function bulletsOf(markdown, heading, within) {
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

// パスの形か。バージョンの番号（0.5.7）は外す。空白のあるものはコマンド（node scripts/x.mjs）とみなして外すが、絶対パスなら、空白のあるディレクトリの下のパスとして受け付ける。
const isPathLike = (s) => /[./\\]/u.test(s) && !/^v?\d+(?:\.\d+)+$/u.test(s) && !/[<>*|"]/u.test(s) && (!/\s/u.test(s) || /^(?:[A-Za-z]:)?[\\/]/u.test(s));

// 箇条書きの1行からパスを取り出す。取り出せなければ空。
// 括弧（全角と半角）の外のインラインコード、インラインコードが無ければ「、」と「,」で分けた語、括弧の中のインラインコードの順に探す。
// インラインコードの中の括弧（app/(group)/page.tsx）は、パスの一部として残す。
export function pathsOfBullet(line) {
  const outer = [];
  const inner = [];
  let rest = "";
  let depth = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    const end = c === "`" ? line.indexOf("`", i + 1) : -1;
    if (end !== -1) {
      (depth === 0 ? outer : inner).push(line.slice(i + 1, end).trim());
      i = end;
    } else if (c === "（" || c === "(") depth++;
    else if ((c === "）" || c === ")") && depth > 0) depth--;
    else if (depth === 0) rest += c;
  }
  const paths = outer.length > 0 ? outer.filter(isPathLike) : rest.split(/[、,]/u).map((x) => x.trim()).filter(isPathLike);
  return paths.length > 0 ? paths : inner.filter(isPathLike);
}

// 箇条書きの行の一覧からパスを読む。
// - paths：ルートからの相対パス。ルート自身は「.」、ルートの外は絶対パス（どれも / 区切り）
// - unparsed：パスを取り出せなかった行
// - none：「なし」の行があったか
// 雛形の括弧だけの行（「（ワーカーが…）」）は、無いものとして扱う。
export function readPaths(root, lines) {
  const out = { paths: [], unparsed: [], none: false };
  for (const line of lines) {
    if (/^(?:なし|無し)/u.test(line)) {
      out.none = true;
      continue;
    }
    const found = pathsOfBullet(line);
    if (found.length === 0) {
      if (!/^（.*）$/u.test(line)) out.unparsed.push(line);
      continue;
    }
    for (const raw of found) {
      const abs = resolve(root, raw.replace(/^~(?=[\\/])/u, () => homedir()));
      const p = abs === resolve(root) ? "." : toRelative(root, abs) ?? abs.replace(/\\/gu, "/");
      if (!out.paths.includes(p)) out.paths.push(p);
    }
  }
  return out;
}

export const editablePaths = (root, markdown) => readPaths(root, bulletsOf(markdown, /^## 編集してよいファイル\s*$/u));
export const changedPaths = (root, markdown) => readPaths(root, bulletsOf(markdown, /^### 変えたファイル\s*$/u, /^## 結果\s*$/u));

// ---- スキルの呼び出しのタスク ----

// リーダーのタブで呼ばれても、ワーカーに委任しないスキル（Skill の名前）。
// mod（mods/plan-dispatch-view/hooks/register.tsx）の KEEP_SKILLS と同じにする（tests/plan-dispatch.test.mjs が一致を確かめる）。
// - plan-dispatch：チームの操作で、リーダーが実行する
// - git-commit、ship（ship-local）、steward：git の操作は、リーダーが利用者に頼まれたときに行う
// - update-config ほか：リーダーのタブ自身の設定や進め方を変える
export const KEEP_SKILLS = ["plan-dispatch", "git-commit", "ship", "ship-local", "steward", "update-config", "keybindings-help", "fewer-permission-prompts", "loop", "schedule"];

// 呼び出し名（/ngram:plan-review、plan-review:plan-review、plan-review）から、Skill の名前（最後のコロンの後ろ）を取り出す。
export const skillNameOf = (invoked) => String(invoked).trim().replace(/^\//u, "").split(":").at(-1);

// タスクのファイルの「## スキルの呼び出し」の節の、最初のコードブロックの「/名前 引数」の行を読む。節か行が無ければ null。
export function skillCallOf(markdown) {
  const lines = String(markdown).replace(/\r\n/gu, "\n").split("\n");
  const s = lines.findIndex((l) => /^## スキルの呼び出し\s*$/u.test(l));
  if (s === -1) return null;
  let fence = false;
  for (const line of lines.slice(s + 1)) {
    if (/^## /u.test(line)) return null;
    if (/^\s*`{3,}/u.test(line)) {
      if (fence) return null;
      fence = true;
      continue;
    }
    const m = fence ? line.match(/^\/(\S+)(?:\s+(.*?))?\s*$/u) : null;
    if (m !== null) return { command: m[1], args: m[2] ?? "" };
  }
  return null;
}

// 比べるためのパス。Windows では大文字と小文字を区別しない。
const comparable = (p) => (process.platform === "win32" ? p.toLowerCase() : p).replace(/\/+$/u, "");

// path が scope（ファイルかディレクトリ）と同じか、その下にあるか。
export function covers(scope, path) {
  const [s, p] = [comparable(scope), comparable(path)];
  return s === "." ? !isAbsolute(p) : p === s || p.startsWith(`${s}/`);
}
export const overlaps = (a, b) => covers(a, b) || covers(b, a);

// チームのファイルか。範囲の外の変更として数えない。
export const isDispatchPath = (p) => covers("plan/.dispatch", p);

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


export const LOCK_WAIT_MS = 5000;
export const LOCK_POLL_MS = 50;
export const LOCK_STALE_MS = 30000;

// <path>.lock を排他の作成（wx）で取り、fn を実行してから外す。fn の戻り値を返す。
// 取れなければ LOCK_POLL_MS ごとに LOCK_WAIT_MS まで待ち、待っても取れなければ例外を投げる。
// ロックが既にある（EEXIST）ときのほか、一時的なエラー（TRANSIENT_CODES）のときも待つ。Windows では、ほかのプロセスが
// 外している途中のロックを開くと EPERM になるため。権限が本当に無いときは、期限で終わり、最後のエラーを例外のメッセージに含める。
// LOCK_STALE_MS より古いロックは、止まったプロセスのものとみなして消す。
// openLock と removeLock は、テストで一時的なエラーを起こすためのもの。
export function withLock(path, fn, { waitMs = LOCK_WAIT_MS, staleMs = LOCK_STALE_MS, openLock = (p) => openSync(p, "wx"), removeLock = (p) => rmSync(p, { force: true }) } = {}) {
  const lock = `${path}.lock`;
  const deadline = Date.now() + waitMs;
  for (;;) {
    let fd;
    try {
      fd = openLock(lock);
    } catch (err) {
      if (TRANSIENT_CODES.has(err?.code)) {
        if (Date.now() >= deadline) throw new Error(`${lock} を取れない（${waitMs}ミリ秒待った。最後のエラー: ${err.code}: ${err.message}）`);
        sleep(LOCK_POLL_MS);
        continue;
      }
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
      continue;
    }
    try {
      writeFileSync(fd, JSON.stringify({ pid: process.pid, at: isoNow() }));
    } catch (err) {
      // ロックの中身を書けなかった。取ったロックを残さない。
      closeSync(fd);
      removeLock(lock);
      throw err;
    }
    closeSync(fd);
    break;
  }
  try {
    return fn();
  } finally {
    // 外すのも、一時的なエラーなら取り直す。外せなくても、fn の結果は変えない。残ったロックは LOCK_STALE_MS で古いものとして消される。
    try {
      retryTransient(() => removeLock(lock));
    } catch (err) {
      process.stderr.write(`${lock} を外せなかった（${err?.code ?? ""} ${err?.message ?? err}）。${LOCK_STALE_MS / 1000}秒たつと、古いロックとして消される\n`);
    }
  }
}

// data を JSON にして、一時ファイルに書いてから path にリネームする。読む側が書きかけのファイルを読まないため。
// リネームが一時的なエラー（TRANSIENT_CODES）で失敗したら（Windows で、ほかのプロセスが開いているとき）、RENAME_WAIT_MS ごとに RENAME_TRIES 回まで試す。
// 失敗し続けたら一時ファイルを消して例外を投げる。path は前の内容のまま残る。
export function writeJsonAtomic(path, data) {
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  for (let i = 1; ; i++) {
    try {
      renameSync(tmp, path);
      return;
    } catch (err) {
      if (TRANSIENT_CODES.has(err?.code) && i < RENAME_TRIES) {
        sleep(RENAME_WAIT_MS);
        continue;
      }
      rmSync(tmp, { force: true });
      throw err;
    }
  }
}

// ---- GitHub ----

// gh pr view <番号> --json <フィールド> の結果のオブジェクト。読めなければ null。
// 環境変数 PLAN_DISPATCH_GH にスクリプトのパスがあれば、gh の代わりに node <そのスクリプト> pr view … を実行する（テスト用）。
// cwd を省くと、今の作業ディレクトリのリポジトリを読む。
function prView(number, field, cwd) {
  const fake = process.env.PLAN_DISPATCH_GH;
  const args = ["pr", "view", String(number), "--json", field];
  const [cmd, all] = fake ? [process.execPath, [fake, ...args]] : ["gh", args];
  try {
    const r = spawnSync(cmd, all, { encoding: "utf8", timeout: 30000, shell: false, ...(cwd !== undefined ? { cwd } : {}) });
    if (r.status !== 0) return null;
    const data = JSON.parse(r.stdout);
    return typeof data === "object" && data !== null ? data : null;
  } catch {
    return null;
  }
}

// PR の状態（OPEN、MERGED、CLOSED）。読めなければ null。
export function prState(number, cwd) {
  const state = prView(number, "state", cwd)?.state;
  return typeof state === "string" ? state : null;
}

// PR のファイルのパス（リポジトリのルートからの / 区切り）。読めなければ null。
export function prFiles(number, cwd) {
  const files = prView(number, "files", cwd)?.files;
  if (!Array.isArray(files)) return null;
  return files.map((f) => f?.path).filter((p) => typeof p === "string" && p !== "");
}

// ---- ワーカーの選択 ----
// 割り当てるタスク（target）と、ワーカーの組に点数を付ける。ワーカーの今のセッションが過去に担当したタスク（tasks[].sessionId が同じもの）
// それぞれとの関係の重みの最大を点数とし、そのタスクを終えたあとに会話が圧縮されていれば半分にする。詳しいことは plan/20261224_plan-dispatch-worker-choice.md。

export const CHOICE_WEIGHTS = { depends: 4, chain: 3, files: 2, plan: 1 };
const CHOICE_LABELS = { depends: "先に終わる必要があるタスク", chain: "同じ一連のタスク", files: "ファイルが重なるタスク", plan: "同じPlanのタスク" };
const PLAN_REF = /plan\/\d{8}_[\w.-]+\.md/gu;

// 動いているセッションの記録（名前、セッションのID、作業フォルダー）。公開された形式ではないので、読めなければ null を返す。
export function readSessions(notices = []) {
  const dir = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "sessions");
  const out = [];
  try {
    for (const name of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
      let r;
      try {
        r = JSON.parse(readFileSync(join(dir, name), "utf8"));
      } catch {
        continue;
      }
      if (typeof r?.sessionId !== "string" || typeof r.name !== "string" || !Number.isInteger(r.pid)) continue;
      try {
        process.kill(r.pid, 0);
      } catch (err) {
        if (err?.code !== "EPERM") continue;
      }
      out.push({ session: r.name, sessionId: r.sessionId, cwd: typeof r.cwd === "string" ? r.cwd : "" });
    }
  } catch {
    // ディレクトリが無い。
  }
  if (out.length > 0) return out;
  notices.push(`Claude Code のセッションの記録（${dir.replace(/\\/gu, "/")}）を読めないので、参照が一致したセッションだけを扱った`);
  return null;
}

// ワーカーの今のセッションのID。セッションの記録（sessions）に、名前がワーカーの session と同じ記録が1つだけあれば、そのID。
// 無いか、決められなければ、workers[].sessionId（join のときの値。無ければ空）。
export function currentSessionId(sessions, w) {
  const same = Array.isArray(sessions) ? sessions.filter((s) => s.session === w.session) : [];
  if (same.length === 1) return same[0].sessionId;
  return typeof w.sessionId === "string" ? w.sessionId : "";
}

// 会話の記録（<設定のディレクトリ>/projects/*/<セッションのID>.jsonl）にある、会話の圧縮の日時（ミリ秒）の一覧。
// 記録が見つからないか読めなければ null。記録の形式は公開されていないので、compact_boundary の行だけを読む。
export function compactTimes(sessionId, configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude")) {
  if (typeof sessionId !== "string" || !/^[\w-]+$/u.test(sessionId)) return null;
  try {
    const projects = join(configDir, "projects");
    for (const d of readdirSync(projects, { withFileTypes: true }).filter((x) => x.isDirectory()).map((x) => x.name).sort()) {
      const path = join(projects, d, `${sessionId}.jsonl`);
      if (!existsSync(path)) continue;
      const out = [];
      for (const line of readFileSync(path, "utf8").split("\n")) {
        if (!line.includes('"compact_boundary"')) continue;
        try {
          const j = JSON.parse(line);
          const at = Date.parse(j.timestamp);
          if (j.subtype === "compact_boundary" && Number.isFinite(at)) out.push(at);
        } catch {
          // 書きかけの行は数えない。
        }
      }
      return out.sort((a, b) => a - b);
    }
  } catch {
    // projects が無い。
  }
  return null;
}

// タスクの一連のタスクの最初のID。chain が無くても、ほかのタスクの chain に書かれていれば、そのタスク自身のID。
const chainOf = (team, t) => (typeof t.chain === "string" && t.chain !== "" ? t.chain : tasksOf(team).some((o) => o.chain === t.id) ? t.id : undefined);

// 選択に使うタスクの情報（dependsOn、chain、編集してよいファイル、変えたファイル、書かれたPlan）。markdown を省くとタスクのファイルを読む。
export function choiceTarget(root, teamId, team, t, markdown) {
  let md = markdown;
  if (md === undefined) {
    try {
      md = readFileSync(join(teamDir(root, teamId), "tasks", `${t.id}.md`), "utf8");
    } catch {
      md = "";
    }
  }
  return {
    id: t.id,
    dependsOn: Array.isArray(t.dependsOn) ? t.dependsOn : [],
    chain: chainOf(team, t),
    editable: editablePaths(root, md).paths,
    changed: changedPaths(root, md).paths,
    plans: [...new Set(md.match(PLAN_REF) ?? [])],
  };
}

// タスクの作業を終えた日時（ミリ秒）。done の報告のファイル（reports/ と reports/done/）の受け取った日時、無ければタスクのファイルの更新日時。
function finishedTimes(root, teamId) {
  const out = new Map();
  const stamp = (s) => Date.parse(s.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z$/u, "$1-$2-$3T$4:$5:$6.$7Z"));
  for (const dir of [reportsDir(root, teamId), join(reportsDir(root, teamId), "done")]) {
    let names = [];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      const m = name.match(REPORT_NAME);
      if (m === null || m[3] !== "done") continue;
      const at = stamp(m[1]);
      if (Number.isFinite(at)) out.set(m[2], Math.max(out.get(m[2]) ?? 0, at));
    }
  }
  return (id) => out.get(id) ?? readTaskFile(root, teamId, id)?.mtimeMs ?? 0;
}

// 割り当てられる状態のワーカーか（assign の操作の、ワーカーについての3つの止まる条件と同じ）。止まる理由か null を返す。
export function isFreeWorker(team, w) {
  if (w.status === "gone" || w.status === "invited") return `参加していない（${w.status}）`;
  if (w.lastRequest?.answered === false) return `前の依頼（${w.lastRequest?.kind} ${w.lastRequest?.task ?? ""}）への報告を処理していない`;
  const busy = activeTasksOf(team, w.id);
  if (busy.length > 0) return `担当中のタスク（${busy.map((x) => x.id).join("、")}）がある`;
  return null;
}

// target（choiceTarget の値）に対する、workers（workers[] の要素）の点数の順。同じ入力からいつも同じ順を返す。
// 返り値の各要素：worker（ID）、score、from（点数の元のタスクID。無ければ空）、why（関係の種類）、compacted（元のタスクのあとに圧縮されたか。分からなければ null）、reason（1行の理由）。
// Copilot のワーカーは点数を付けず、copilot: true を付けて最後に並べる。
// options.compacts：セッションのID から圧縮の日時の一覧（読めなければ null）を返す関数。省くと会話の記録を読む。
// options.sessions：readSessions の値（省くと読む）。ワーカーの今のセッションのIDを決めるのに使う。
export function rankWorkers(root, teamId, team, target, workers, { compacts = (sid) => compactTimes(sid), sessions = readSessions() } = {}) {
  const tasks = tasksOf(team);
  const finished = finishedTimes(root, teamId);
  const cache = new Map();
  const compactOf = (sid) => {
    if (!cache.has(sid)) cache.set(sid, compacts(sid));
    return cache.get(sid);
  };
  const ranked = [];
  for (const w of workers) {
    if (w.session === "copilot") {
      ranked.push({ worker: w.id, score: 0, from: "", why: [], compacted: null, copilot: true, reason: `${w.id}：Copilotのワーカー（自動では選ばない）` });
      continue;
    }
    const sid = currentSessionId(sessions, w);
    let best = { score: 0, from: "", why: [], at: 0, compacted: null };
    if (sid !== "") {
      for (const p of tasks) {
        if (p.id === target.id || p.sessionId !== sid || p.status !== "done") continue;
        const info = choiceTarget(root, teamId, team, p);
        const why = [];
        if (target.dependsOn.includes(p.id)) why.push("depends");
        if (target.chain !== undefined && target.chain === info.chain) why.push("chain");
        if (target.editable.some((a) => [...info.changed, ...info.editable].some((b) => overlaps(a, b)))) why.push("files");
        if (target.plans.some((x) => info.plans.includes(x))) why.push("plan");
        if (why.length === 0) continue;
        const at = finished(p.id);
        const times = compactOf(sid);
        const compacted = times === null ? null : times.some((c) => c > at);
        const score = Math.max(...why.map((x) => CHOICE_WEIGHTS[x])) * (compacted ? 0.5 : 1);
        if (score > best.score || (score === best.score && at > best.at)) best = { score, from: p.id, why, at, compacted };
      }
    }
    const after = best.compacted === null ? "圧縮は確かめていない" : best.compacted ? "その後に会話が圧縮された" : "その後の圧縮は無い";
    const reason = best.from === "" ? `${w.id}：関係するタスクを終えていない` : `${w.id}：${best.from}（${CHOICE_LABELS[best.why[0]]}）を終えた同じセッション。${after}`;
    ranked.push({ worker: w.id, score: best.score, from: best.from, why: best.why, compacted: best.compacted, reason, at: best.at });
  }
  const byId = (a, b) => (a.worker < b.worker ? -1 : a.worker > b.worker ? 1 : 0);
  ranked.sort((a, b) => Number(a.copilot === true) - Number(b.copilot === true) || b.score - a.score || (b.at ?? 0) - (a.at ?? 0) || byId(a, b));
  return ranked.map(({ at, ...rest }) => rest);
}

// PR のコミット（sha と件名の組）。読めなければ null。
export function prCommits(number, cwd) {
  const commits = prView(number, "commits", cwd)?.commits;
  if (!Array.isArray(commits)) return null;
  return commits
    .map((c) => ({ sha: typeof c?.oid === "string" ? c.oid : "", subject: typeof c?.messageHeadline === "string" ? c.messageHeadline : "" }))
    .filter((c) => c.sha !== "");
}
