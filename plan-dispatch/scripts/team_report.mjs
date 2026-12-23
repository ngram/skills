#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ngram
//
// plan-dispatch のリーダーが、利用者にチームの状況を報告するときの一覧を、担当のワーカー名を付けた Markdown で出すスクリプト。
// 依存パッケージは無く、Node.js 18 以降の標準機能だけで動く。ファイルは読むだけで、何も書かない。
//
// 使い方: node team_report.mjs <ルート> <チームID> [--asks] [--todos]
//
// - <ルート>：plan/.dispatch/ のあるディレクトリ（gitのメインの作業ツリーのルート）
// - --asks：「利用者の答え待ち」の節だけを出す。--todos：「ToDo」の節だけを出す。両方を付けると、その2つを出す
//
// 出力：節ごとに「### <節の名前>」の見出しと、1行に1件の箇条書き。行の無い節は出さない。行が1つも無ければ何も出さない。
//   Copilot のワーカーの行があれば、最初に「Copilot：WA03」の行を出す（ワーカーIDとの対応）。
//   行の形は報告の書き方の決まり（「- T55（WA04）：題名」、補足は「 — 」でつなぐ）で、ワーカー名は team_file.mjs の taskRef と workerLabel が作る。
// 終了コード：0は出力した（行が無いときも）、1は引数の誤りか team.json を読めない。
//   todo.json を読めないときは、ToDo の節を出さずに、標準エラー出力に知らせ、ほかの節は出す（終了コードは0）。
//
// 節（条件の詳しいことは plan/20261207_plan-dispatch-leader-ledger.md の「報告のスクリプトの出力」）：
// - 利用者の答え待ち：asks[] のうち、答えが空で保留にしていない事項
// - 作業中：担当中のタスクで status が assigned
// - 進められない：担当中のタスクで status が blocked（note を添える）
// - 結果の確認待ち：status が done で、closed でなく、goal が planned でなく、delivery が planned（team_check.mjs の unchecked-done と同じ）
// - コミットかマージが残っている：status が done で、closed でなく、delivery が goal に届いていない（結果の確認待ちを除く）
// - 未割り当て：status が pending で、closed でない（先に終わる必要があるタスクが残っていれば添える）
// - 空いているワーカー：status が idle のワーカー
// - ToDo：todo.json の ToDo。保留から入ったもの（from がある）には、「TD09（保留、T55、WA02）」の形で印と元を添える
// どのタスクにも delivery が無いチーム（今までの team.json）では、結果の確認待ちと、コミットかマージが残っているの節を出さない。
//
// 新しいタブのコマンド: node team_report.mjs <ルート> <チームID> --tabs [<数>] [--except <ワーカーID,...>]
// - タブごとに、/rename <ワーカーID> と、参加のコマンド（<呼ばれた名前> join <チームID> <ワーカーID> <リーダーの名前>）の2行を、
//   1つのコードブロックにまとめて出す。前に、2回に分けて入力することの添え書きを出す。
//   2回に分けるのは、2行を1回で送ると、2行目も /rename の引数になり、セッションの名前が2行分の文字列になるため。
//   コマンドは入力の先頭でだけ認識され、後ろの文字列はすべて引数になる（Claude Code 2.1.332 の claude -p に2行の入力を送って確かめた）。
//   /rename を先に入力してもらうのは、join を送る時点でセッション名がワーカーIDになっていれば、session も進捗のペインの名前も最初からワーカーIDになるため。
// - ワーカーID：gone のワーカー（Copilot を除く）のIDを番号の小さい順に使い直し、足りなければ、workers[] のIDの最大の番号の次から振る
//   （team_file.mjs の freeWorkerIds）。--except のIDは使わない（sync の reusable のIDを渡す）
// - 数を省くと、すぐに始められるタスク（pending で閉じておらず、先に終わる必要があるタスクがすべて終わったもの）の数から、
//   idle のワーカーの数を引いた数にする
// - 上限：maxAgents（無ければ10）から、gone でないワーカーの数を引いた数。超えれば上限に切り詰め、標準エラー出力に知らせる
// - 数が0なら何も出さない。リーダーの名前は team.json の leader を使う（sync のあとに実行する）
//
// ワーカーの候補: node team_report.mjs <ルート> <チームID> --pick [<タスクID>...]
// - タスクごとに、参加しているワーカー（gone と invited を除く）を、team_file.mjs の rankWorkers の点数の順に、状態と理由と一緒に表で出す
// - タスクを省くと、すぐに始められるタスク（--tabs と同じ数え方）すべてを出し、点数の高い組から順に、空いているワーカーと結んだ組み合わせを添える
// - 読むだけで、何も書かない。割り当ては team_update.mjs の assign で行う

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { asksOf, choiceTarget, copilotLegend, freeWorkerIds, isActiveTask, isFreeWorker, rankWorkers, isOpenAsk, readTeam, readTodo, taskRef, tasksOf, teamPath, workerLabel, workersOf } from "./team_file.mjs";

const USAGE = "使い方: node team_report.mjs <ルート> <チームID> [--asks] [--todos] | --tabs [<数>] [--except <ワーカーID,...>] | --pick [<タスクID>...]";
const FLAGS = new Set(["--asks", "--todos"]);
const DEFAULT_MAX_AGENTS = 10;

// 実装状況の段階の順と、補足に書く語。
const DELIVERY_ORDER = ["planned", "implemented", "committed", "merged"];
const DELIVERY_LABEL = { planned: "Plan済み", implemented: "実装済み", committed: "コミット済み", merged: "マージ済み" };

// タスクが終わったか（先に終わる必要があるタスクの判定に使う）。
const isFinished = (t) => t.status === "done" || t.closed === true;

// 「- <ref>：<題名>」の行。題名が無ければ、ref だけにする。補足は「 — 」でつなぐ。
function line(ref, title, extra) {
  const head = typeof title === "string" && title !== "" ? `${ref}：${title}` : ref;
  return `- ${head}${extra ? ` — ${extra}` : ""}`;
}

// 保留から入った ToDo の元の、ワーカー名。元のチームの team.json が読めなければ null。
function heldWorker(root, teamId, team, todo) {
  let src = team;
  if (todo.fromTeam && todo.fromTeam !== teamId) {
    try {
      src = readTeam(root, todo.fromTeam);
    } catch {
      return null;
    }
  }
  const from = todo.from;
  const task = tasksOf(src).find((t) => t.id === from);
  if (task !== undefined) return workerLabel(src, task.worker);
  const ask = asksOf(src).find((a) => a.id === from);
  if (ask !== undefined && typeof ask.task === "string" && ask.task !== "") {
    const t = tasksOf(src).find((x) => x.id === ask.task);
    return `${ask.task}、${workerLabel(src, t?.worker)}`;
  }
  return null;
}

// ToDo の行。保留から入ったものには「（保留、<元>、<ワーカー名>）」を添える。元のチームが違えば、元の前にチームIDを付ける。
function todoLine(root, teamId, team, todo) {
  if (typeof todo.from !== "string" || todo.from === "") return line(todo.id, todo.title);
  const origin = todo.fromTeam && todo.fromTeam !== teamId ? `${todo.fromTeam}の${todo.from}` : todo.from;
  const worker = heldWorker(root, teamId, team, todo);
  return line(`${todo.id}（保留、${origin}${worker ? `、${worker}` : ""}）`, todo.title);
}

export function report(root, teamId, team, { asksOnly = false, todosOnly = false, todo = null } = {}) {
  const all = !asksOnly && !todosOnly;
  const tasks = tasksOf(team);
  const tracked = tasks.some((t) => typeof t.delivery === "string");
  const sections = [];
  const add = (name, lines) => {
    if (lines.length > 0) sections.push([name, lines]);
  };

  if (all || asksOnly) {
    add(
      "利用者の答え待ち",
      asksOf(team)
        .filter(isOpenAsk)
        .map((a) => line(a.id, a.text, typeof a.task === "string" && a.task !== "" ? taskRef(team, a.task) : "")),
    );
  }
  if (all) {
    add("作業中", tasks.filter((t) => isActiveTask(t) && t.status === "assigned").map((t) => line(taskRef(team, t), t.title)));
    add("進められない", tasks.filter((t) => isActiveTask(t) && t.status === "blocked").map((t) => line(taskRef(team, t), t.title, t.note)));
    if (tracked) {
      const unchecked = (t) => t.status === "done" && t.closed !== true && (t.goal ?? "merged") !== "planned" && t.delivery === "planned";
      add("結果の確認待ち", tasks.filter(unchecked).map((t) => line(taskRef(team, t), t.title)));
      const remaining = tasks.filter((t) => {
        if (t.status !== "done" || t.closed === true || unchecked(t)) return false;
        const have = DELIVERY_ORDER.indexOf(t.delivery);
        const goal = DELIVERY_ORDER.indexOf(t.goal ?? "merged");
        return have !== -1 && goal !== -1 && have < goal;
      });
      add(
        "コミットかマージが残っている",
        remaining.map((t) => {
          const prs = Array.isArray(t.prs) && t.prs.length > 0 ? `、PR ${t.prs.map((n) => `#${n}`).join(", ")}` : "";
          return line(taskRef(team, t), t.title, `${DELIVERY_LABEL[t.delivery]}${prs}`);
        }),
      );
    }
    add(
      "未割り当て",
      tasks
        .filter((t) => t.status === "pending" && t.closed !== true)
        .map((t) => {
          const waiting = (Array.isArray(t.dependsOn) ? t.dependsOn : []).filter((id) => {
            const d = tasks.find((x) => x.id === id);
            return d === undefined || !isFinished(d);
          });
          return line(taskRef(team, t), t.title, waiting.length > 0 ? `${waiting.join("、")}の完了待ち` : "");
        }),
    );
    add(
      "空いているワーカー",
      workersOf(team)
        .filter((w) => w.status === "idle")
        .map((w) => `- ${workerLabel(team, w.id)}`),
    );
  }
  if ((all || todosOnly) && todo !== null) {
    add("ToDo", todo.todos.map((d) => todoLine(root, teamId, team, d)));
  }

  if (sections.length === 0) return "";
  const out = [];
  const legend = copilotLegend(team);
  if (legend !== null && sections.some(([, lines]) => lines.some((l) => l.includes("Copilot")))) out.push(legend, "");
  for (const [name, lines] of sections) out.push(`### ${name}`, "", ...lines, "");
  return out.join("\n");
}

// すぐに始められるタスク：pending で閉じておらず、先に終わる必要があるタスクがすべて終わったもの。
function readyTasks(team) {
  const tasks = tasksOf(team);
  return tasks.filter((t) => t.status === "pending" && t.closed !== true && (Array.isArray(t.dependsOn) ? t.dependsOn : []).every((id) => { const d = tasks.find((x) => x.id === id); return d !== undefined && isFinished(d); }));
}

// ワーカーの候補の表。ids を省くと（null）、すぐに始められるタスクすべて。知らないタスクIDがあれば例外を投げる。
// options.compacts は rankWorkers に渡す（テスト用）。
export function pick(root, teamId, team, ids = null, options = {}) {
  const tasks = tasksOf(team);
  const targets = ids === null ? readyTasks(team) : ids.map((id) => tasks.find((t) => t.id === id) ?? (() => { throw new Error(`タスク${id}が無い`); })());
  if (targets.length === 0) return "すぐに始められるタスクは無い。\n";
  const workers = workersOf(team).filter((w) => w.status !== "gone" && w.status !== "invited");
  const out = [];
  const pairs = [];
  for (const t of targets) {
    out.push(`## ${t.id}：${t.title ?? ""}`, "", "| ワーカー | 状態 | 点数 | 理由 |", "| --- | --- | --- | --- |");
    for (const r of rankWorkers(root, teamId, team, choiceTarget(root, teamId, team, t), workers, options)) {
      const w = workers.find((x) => x.id === r.worker);
      const stop = isFreeWorker(team, w);
      out.push(`| ${r.worker} | ${stop === null ? "空き" : stop} | ${r.copilot ? "-" : r.score} | ${r.reason} |`);
      if (stop === null && !r.copilot) pairs.push({ task: t.id, worker: r.worker, score: r.score });
    }
    out.push("");
  }
  if (ids === null && targets.length > 1) {
    // 点数の高い組から順に、まだ使っていないタスクとワーカーを結ぶ（同じ点数ならタスク、ワーカーの順）。
    const order = (a, b) => b.score - a.score || targets.findIndex((t) => t.id === a.task) - targets.findIndex((t) => t.id === b.task) || (a.worker < b.worker ? -1 : a.worker > b.worker ? 1 : 0);
    const used = new Set();
    const lines = [];
    for (const p of pairs.sort(order)) {
      if (used.has(p.task) || used.has(p.worker)) continue;
      used.add(p.task);
      used.add(p.worker);
      lines.push(`- ${p.task} → ${p.worker}（点数${p.score}）`);
    }
    out.push("## 組み合わせ", "", ...(lines.length > 0 ? lines : ["- 空いているワーカーがいない"]), "");
  }
  return out.join("\n");
}

function mainPick(argv) {
  const i = argv.indexOf("--pick");
  const rest = [...argv.slice(0, i), ...argv.slice(i + 1)];
  if (rest.length < 2 || rest.some((a) => a === "" || a.startsWith("--"))) return usage();
  const [root, teamId, ...ids] = rest;
  let team;
  try {
    team = readTeam(root, teamId);
  } catch (err) {
    console.error(`team.json を読めない: ${teamPath(root, teamId)}（${err?.message ?? err}）`);
    return 1;
  }
  try {
    process.stdout.write(pick(root, teamId, team, ids.length > 0 ? ids : null));
  } catch (err) {
    console.error(err?.message ?? err);
    return 1;
  }
  return 0;
}

// 新しいタブのコマンド。count を省くと（null）、すぐに始められるタスクの数から idle のワーカーの数を引いた数にする。
// 返り値は、出力する文と、標準エラー出力に出す知らせ。
export function tabs(teamId, team, { count = null, except = [] } = {}) {
  const notes = [];
  const tasks = tasksOf(team);
  const workers = workersOf(team);
  const ready = readyTasks(team);
  let n = count ?? Math.max(0, ready.length - workers.filter((w) => w.status === "idle").length);
  const max = Number.isInteger(team.maxAgents) && team.maxAgents >= 1 ? team.maxAgents : DEFAULT_MAX_AGENTS;
  const limit = Math.max(0, max - workers.filter((w) => w.status !== "gone").length);
  if (n > limit) {
    notes.push(limit === 0 ? `ワーカーの数が上限（${max}）に達しているので、タブのコマンドを出さない` : `タブの数を、上限（${max}）までの${limit}に切り詰めた`);
    n = limit;
  }
  if (n === 0) return { text: "", notes };
  const invoked = typeof team.invokedAs === "string" && team.invokedAs !== "" ? team.invokedAs : "/plan-dispatch";
  const name = invoked.startsWith("/") ? invoked : `/${invoked}`;
  const out = [`新しいタブを${n}つ開き、各タブで、次の2行を1行ずつ、2回に分けて入力する。2行目（参加のコマンド）は、入力しなくてもよい（リーダーが招待する）。`, ""];
  for (const id of freeWorkerIds(team, n, except)) out.push("```text", `/rename ${id}`, `${name} join ${teamId} ${id} ${team.leader ?? ""}`, "```", "");
  return { text: out.join("\n"), notes };
}

function mainTabs(argv) {
  const i = argv.indexOf("--tabs");
  const rest = [...argv.slice(0, i), ...argv.slice(i + 1)];
  let count = null;
  let except = [];
  const pos = [];
  for (let k = 0; k < rest.length; k++) {
    if (rest[k] === "--except") {
      if (k + 1 >= rest.length) return usage();
      except = rest[++k].split(/[,、]/u).map((x) => x.trim()).filter(Boolean);
    } else if (rest[k].startsWith("--")) return usage();
    else pos.push(rest[k]);
  }
  if (pos.length === 3) {
    if (!/^\d+$/u.test(pos[2])) return usage();
    count = Number(pos.pop());
  }
  if (pos.length !== 2 || pos.some((a) => a === "")) return usage();
  const [root, teamId] = pos;
  let team;
  try {
    team = readTeam(root, teamId);
  } catch (err) {
    console.error(`team.json を読めない: ${teamPath(root, teamId)}（${err?.message ?? err}）`);
    return 1;
  }
  const { text, notes } = tabs(teamId, team, { count, except });
  for (const n of notes) console.error(n);
  if (text !== "") process.stdout.write(text);
  return 0;
}

function usage() {
  console.error(USAGE);
  return 1;
}

function main(argv) {
  if (argv.includes("--tabs")) return mainTabs(argv);
  if (argv.includes("--pick")) return mainPick(argv);
  const args = argv.filter((a) => !FLAGS.has(a));
  if (args.length !== 2 || args.some((a) => a === "" || a.startsWith("--"))) {
    console.error(USAGE);
    return 1;
  }
  const [root, teamId] = args;
  let team;
  try {
    team = readTeam(root, teamId);
  } catch (err) {
    console.error(`team.json を読めない: ${teamPath(root, teamId)}（${err?.message ?? err}）`);
    return 1;
  }
  const asksOnly = argv.includes("--asks");
  const todosOnly = argv.includes("--todos");
  let todo = null;
  if (!asksOnly || todosOnly) {
    try {
      todo = readTodo(root);
    } catch (err) {
      console.error(`ToDo の節を出さない（${err?.message ?? err}）`);
    }
  }
  const text = report(root, teamId, team, { asksOnly, todosOnly, todo });
  if (text !== "") process.stdout.write(text);
  return 0;
}

// テストから report を読み込んだときは、main を実行しない。
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
