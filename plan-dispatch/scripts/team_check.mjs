#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ngram
//
// plan-dispatch のリーダーが、team.json と、タスクのファイルの結果の節、PR の状態を突き合わせて、
// 取りこぼし（報告を処理していない、記録が食い違っている、マージ済みなのに記録していない）を見つけるためのスクリプト。
// 依存パッケージは無く、Node.js 18 以降の標準機能だけで動く。ファイルは読むだけで、何も書かない。
//
// 使い方: node team_check.mjs <ルート> <チームID> [--gh]
//
// - <ルート>：plan/.dispatch/ のあるディレクトリ（gitのメインの作業ツリーのルート）
// - --gh：delivery が committed のタスクの PR の状態を、gh pr view <番号> --json state で確かめる。
//   環境変数 PLAN_DISPATCH_GH にスクリプトのパスがあれば、gh の代わりに node <そのスクリプト> pr view … を実行する（テスト用）
//
// 出力：ずれを1行に1件のJSONで出力する。ずれが無ければ何も出力しない。
//   {"kind":"<種類>","task":"<タスクID>","worker":"<ワーカーID>","detail":"<説明>"}（task と worker は、当てはまらなければ null）
// 終了コード：最後まで確かめられれば、ずれの有無によらず0。引数が誤っているか、team.json が読めなければ1。
//
// 「担当中のタスク」は、tasks[].worker があり、status が assigned か blocked で、closed が true でないタスク。
// 種類（条件の詳しいことは plan/20261205_plan-dispatch-done-missing.md の「見つけ方」）：
// - unprocessed-result：タスクが assigned で、担当のワーカーの lastRequest がそのタスクへの依頼（assign か answer）で
//   answered が false、タスクのファイルの結果の節の要約が書かれていて、ファイルの更新日時が lastRequest.sentAt より新しい。
//   sentAt が無いか、今より先の日時か、読めなければ、日時を比べずに要約の有無だけで判定し、detail に書く
// - unchecked-done：タスクが done で、closed でなく、goal が planned でなく、delivery が planned
// - worker-mismatch：担当中のタスクで、担当のワーカーの task がそのタスクでない（ワーカーがいないときも）
// - worker-overlap：1つのワーカーの担当中のタスクが2つ以上。ワーカーの task でない方のタスクごとに出す
// - worker-gone：担当中のタスクで、担当のワーカーが gone。Copilot のワーカー（session が copilot）は除く
// - idle-busy：ワーカーが working なのに、task が無いか、そのタスクがそのワーカーの担当中でない
// - unreadable：担当中のタスクのファイルが無いか、読めない
// - pr-merged（--gh のとき）：delivery が committed で、prs の PR がすべて MERGED
// - pr-closed（--gh のとき）：delivery が committed で、prs にマージされずに閉じられた PR がある。detail で unmerged の操作を案内する
// - gh-unavailable（--gh のとき）：gh を実行できないか、PR の状態を読めない。このときは PR のずれを出さない
// - chain-unclosed：同じ chain（一連のタスク）に、status が done で delivery が merged のタスクがあり、終わっていないタスク
//   （status が done でなく、closed でない）が無いのに、status が done で、closed でなく、goal が planned か implemented のタスクがある。タスクごとに出す
// - chain-missing：closed でないタスクの編集してよいファイルに Plan のファイル（plan/ の直下の .md）があり、tasks[] でそれより前の、
//   作業を終えた閉じていない Plan のタスク（goal が planned）が同じファイルを編集したのに、両方が同じ chain でない（team_update.mjs の
//   new の notice と同じ条件）。タスクごとに出し、detail で chain の操作を案内する
// - chain-depends-missing：chain があり最初のタスクでない、closed でないタスクの dependsOn に、同じ chain の前のタスクが1つも無いのに、
//   同じ chain の前に作業を終えた（status が done か closed）タスクがある。detail で chain の操作を案内する（team_update.mjs の linkChain）
// - unrecorded-report：チームの reports/ に、記録していない報告のファイルがある（mod が、リーダーのタブに届いた報告を書く）。
//   報告のファイルごとに出す。task は対象がタスクIDのとき、worker は担当のワーカー（対象がワーカーIDならそのID）
// - open-ask：team.json の asks[] に、答えを待っている事項（answer が空で、heldAs が無い）がある。事項ごとに出す
//
// 結果の節の要約は、「## 結果」の節の中の「### 要約」の、空でない行で判定する。雛形の括弧の文（「（ワーカーが…）」）は数えない。
// team.json の読み込み、担当中のタスクの判定、報告のファイルの読み取りは、team_file.mjs を使う（書き込みの関数は読み込まない）。

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { asksOf, editablePaths, isActiveTask, isOpenAsk, listReports, overlaps, readTaskFile, readTeam, tasksOf, teamDir, teamPath, workersOf } from "./team_file.mjs";

const USAGE = "使い方: node team_check.mjs <ルート> <チームID> [--gh]";

// PR の状態を読む。読めなければ null。
function prState(number) {
  const fake = process.env.PLAN_DISPATCH_GH;
  const [cmd, args] = fake
    ? [process.execPath, [fake, "pr", "view", String(number), "--json", "state"]]
    : ["gh", ["pr", "view", String(number), "--json", "state"]];
  try {
    const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 30000, shell: false });
    if (r.status !== 0) return null;
    const state = JSON.parse(r.stdout).state;
    return typeof state === "string" ? state : null;
  } catch {
    return null;
  }
}

function main(argv) {
  const gh = argv.includes("--gh");
  const args = argv.filter((a) => a !== "--gh");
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
  const tasks = tasksOf(team);
  const workers = workersOf(team);
  const workerOf = new Map(workers.map((w) => [w.id, w]));
  const out = [];
  const emit = (kind, task, worker, detail) => out.push({ kind, task: task ?? null, worker: worker ?? null, detail });

  const active = isActiveTask;

  // タスクのファイルの、要約と更新日時。読めなければ null。
  const fileCache = new Map();
  const taskFile = (id) => {
    if (!fileCache.has(id)) fileCache.set(id, readTaskFile(root, teamId, id));
    return fileCache.get(id);
  };
  const resultNote = (id) => {
    const f = taskFile(id);
    return f === null ? "タスクのファイルを読めない" : f.summary.length > 0 ? "結果の節あり" : "結果の節なし";
  };

  for (const t of tasks) {
    if (active(t)) {
      const file = taskFile(t.id);
      if (file === null) emit("unreadable", t.id, t.worker, "担当中のタスクのファイルが無いか、読めない");
      const w = workerOf.get(t.worker);
      if (w === undefined) {
        emit("worker-mismatch", t.id, t.worker, `担当のワーカー${t.worker}が team.json に無い。${resultNote(t.id)}`);
        continue;
      }
      if (w.task !== t.id) {
        emit("worker-mismatch", t.id, w.id, `ワーカーの task は${w.task ? w.task : "空"}。${resultNote(t.id)}`);
      }
      if (w.status === "gone" && w.session !== "copilot") emit("worker-gone", t.id, w.id, "担当のワーカーがいなくなった");

      // 報告を処理していない見込み。
      const req = w.lastRequest ?? {};
      if (t.status === "assigned" && req.task === t.id && req.answered === false && (req.kind === "assign" || req.kind === "answer") && file !== null && file.summary.length > 0) {
        const sent = typeof req.sentAt === "string" ? Date.parse(req.sentAt) : NaN;
        const valid = Number.isFinite(sent) && sent <= Date.now();
        if (!valid) {
          const why = req.sentAt === undefined ? "sentAt が無い" : `sentAt（${req.sentAt}）が無効`;
          emit("unprocessed-result", t.id, w.id, `結果の節の要約が書かれている（${why}ので、日時を比べずに判定した）。要約の1行目: ${file.summary[0]}`);
        } else if (file.mtimeMs > sent) {
          emit("unprocessed-result", t.id, w.id, `結果の節の要約が、依頼（${req.sentAt}）のあとに書かれている。要約の1行目: ${file.summary[0]}`);
        }
      }
    }
    if (t.status === "done" && t.closed !== true && (t.goal ?? "merged") !== "planned" && t.delivery === "planned") {
      emit("unchecked-done", t.id, t.worker ?? null, "done を記録したまま、結果の確認（delivery の書き直し）が後回しになっている");
    }
  }

  for (const w of workers) {
    const mine = tasks.filter((t) => active(t) && t.worker === w.id);
    if (mine.length >= 2) {
      for (const t of mine.filter((t) => t.id !== w.task)) {
        emit("worker-overlap", t.id, w.id, `担当中のタスクが${mine.length}つある（${mine.map((x) => x.id).join("、")}）。ワーカーの task は${w.task ? w.task : "空"}。${resultNote(t.id)}`);
      }
    }
    if (w.status === "working") {
      const current = tasks.find((t) => t.id === w.task);
      if (!w.task || current === undefined || !active(current) || current.worker !== w.id) {
        emit("idle-busy", w.task || null, w.id, w.task ? `ワーカーは working だが、task の${w.task}は担当中でない` : "ワーカーは working だが、task が空");
      }
    }
  }

  // 一連のタスク（chain）に、マージ済みのタスクがあり、終わっていないタスクが無いのに、閉じていないタスク。
  // team_update.mjs の closeChain と同じ条件（ファイルを読むだけのスクリプトなので、書き込みのあるスクリプトは読み込まない）。
  const chains = new Set(tasks.map((t) => t.chain).filter((c) => typeof c === "string" && c !== ""));
  for (const chain of chains) {
    const members = tasks.filter((t) => t.chain === chain);
    const merged = members.filter((t) => t.status === "done" && t.delivery === "merged");
    if (merged.length === 0 || members.some((t) => t.status !== "done" && t.closed !== true)) continue;
    for (const t of members.filter((x) => x.status === "done" && x.closed !== true && (x.goal === "planned" || x.goal === "implemented"))) {
      emit("chain-unclosed", t.id, t.worker || null, `同じ一連のタスク（${chain}）の${merged.map((x) => x.id).join("、")}がマージ済みなのに、閉じていない`);
    }
  }

  // Plan の続きのタスクに chain を付け忘れたもの。Plan のファイルは、goal の決め方と同じく plan/ の直下の .md とする。
  const PLAN_FILE = /^plan\/[^/]+\.md$/u;
  const pathCache = new Map();
  const pathsOf = (id) => {
    if (!pathCache.has(id)) {
      let paths = [];
      try {
        paths = editablePaths(root, readFileSync(join(teamDir(root, teamId), "tasks", `${id}.md`), "utf8")).paths;
      } catch {
        // 読めないタスクのファイルは、担当中なら unreadable で出る。ここでは重なりを確かめない。
      }
      pathCache.set(id, paths);
    }
    return pathCache.get(id);
  };
  const sameChain = (a, b) => typeof a.chain === "string" && a.chain !== "" && a.chain === b.chain;
  tasks.forEach((t, i) => {
    if (t.closed === true) return;
    const plans = pathsOf(t.id).filter((p) => PLAN_FILE.test(p));
    if (plans.length === 0) return;
    const found = tasks
      .slice(0, i)
      .filter((x) => x.status === "done" && x.closed !== true && x.goal === "planned" && !sameChain(t, x))
      .filter((x) => pathsOf(x.id).some((q) => plans.some((p) => overlaps(p, q))));
    if (found.length === 0) return;
    const x = found[0];
    emit("chain-missing", t.id, t.worker || null, `作業を終えたPlanのタスク（${found.map((y) => y.id).join("、")}）と同じPlanのファイルを編集するのに、一連のタスクになっていない。そのPlanの続きなら chain ${x.chain || x.id} ${t.id} で結び付ける`);
  });

  // 一連のタスクの引き継ぎを dependsOn に書いていないもの。
  const finished = (t) => t.status === "done" || t.closed === true;
  tasks.forEach((t, i) => {
    if (t.closed === true || typeof t.chain !== "string" || t.chain === "" || t.chain === t.id) return;
    const before = tasks.slice(0, i).filter((x) => x.chain === t.chain);
    const deps = Array.isArray(t.dependsOn) ? t.dependsOn : [];
    if (before.some((x) => deps.includes(x.id)) || !before.some(finished)) return;
    emit("chain-depends-missing", t.id, t.worker || null, `一連のタスク（${t.chain}）の前のタスクが、dependsOn に無い。chain ${t.chain} ${t.id} で、作業を終えた前のタスクを書き足す`);
  });

  // 記録していない報告（reports/ に残っているファイル）。
  const taskOf = new Map(tasks.map((t) => [t.id, t]));
  for (const r of listReports(root, teamId)) {
    const isTask = r.target.startsWith("T");
    const task = isTask ? r.target : null;
    const worker = isTask ? taskOf.get(r.target)?.worker || null : r.target;
    const word = r.word !== "" ? `、一言「${r.word}」` : "";
    const from = r.from !== "" ? `、送り主 ${r.from}` : "";
    emit("unrecorded-report", task, worker, `reports/${r.name}（${r.kind}${word}${from}）を、まだ記録していない`);
  }

  // 答えを待っている事項。
  for (const a of asksOf(team).filter(isOpenAsk)) {
    const task = typeof a.task === "string" && a.task !== "" ? a.task : null;
    const worker = task !== null ? taskOf.get(task)?.worker || null : null;
    const at = typeof a.askedAt === "string" && a.askedAt !== "" ? `（${a.askedAt}に尋ねた）` : "";
    emit("open-ask", task, worker, `${a.id}：${typeof a.text === "string" ? a.text : ""}${at}`);
  }

  if (gh) {
    const states = new Map();
    let available = true;
    for (const t of tasks) {
      if (!available || t.delivery !== "committed" || !Array.isArray(t.prs) || t.prs.length === 0) continue;
      const prs = t.prs.filter((n) => Number.isInteger(n) && n > 0);
      for (const n of prs) {
        if (!states.has(n)) states.set(n, prState(n));
        if (states.get(n) === null) {
          available = false;
          break;
        }
      }
      if (!available) break;
      const closed = prs.filter((n) => states.get(n) === "CLOSED");
      if (closed.length > 0) {
        const how = "利用者に、Doneにするか作り直すかを尋ね、team_update.mjs の unmerged <PRの番号>（Doneにするなら --close）で prs から外す";
        emit("pr-closed", t.id, t.worker ?? null, `マージされずに閉じられた PR がある（${closed.map((n) => `#${n}`).join("、")}）。${how}`);
      } else if (prs.length > 0 && prs.every((n) => states.get(n) === "MERGED")) {
        emit("pr-merged", t.id, t.worker ?? null, `PR がすべてマージされた（${prs.map((n) => `#${n}`).join("、")}）`);
      }
    }
    if (!available) {
      // PR のずれは、一部だけ出すと見落としの元になるので、出さない。
      for (let i = out.length - 1; i >= 0; i--) if (out[i].kind === "pr-merged" || out[i].kind === "pr-closed") out.splice(i, 1);
      emit("gh-unavailable", null, null, "gh を実行できないか、PR の状態を読めない（gh が無い、ログインしていない、ネットワークにつながらないなど）");
    }
  }

  for (const line of out) console.log(JSON.stringify(line));
  return 0;
}

process.exitCode = main(process.argv.slice(2));
