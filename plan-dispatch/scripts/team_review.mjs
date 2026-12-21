#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ngram
//
// plan-dispatch のリーダーが、ワーカーの完了を確かめるための材料を1つにまとめるスクリプト。
// ファイルと git status を読むだけで、何も書かない。依存パッケージは無く、Node.js 18 以降の標準機能だけで動く。
//
// 使い方: node team_review.mjs <ルート> <チームID> <タスクID>
//
// 出力（1つの JSON）：
// - summary：結果の節の要約の行
// - rest：結果の節の、要約と変えたファイルのほかの行
// - changed：変えたファイル
// - outside：変えたファイルのうち、編集してよいファイルに入らないもの
// - unparsed：変えたファイルと編集してよいファイルのうち、パスを読み取れなかった行
// - unattributed：git status で変わっているファイルのうち、baselineStatus にも、担当中か終わったタスクの編集してよいファイルにも入らないもの
// - asks：そのタスクの、答えを待っている事項
// - unblocked：このタスクが終わると割り当てられるようになるタスク
// - notice：確かめられなかったこと
//
// outside と unattributed は候補である。編集してよいファイルには文章の指定もあるので、範囲の外かどうかはリーダーが決める。
// 終了コード：0は出力した、1は引数の誤りか、team.json かタスクのファイルを読めない。

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { asksOf, changedPaths, covers, editablePaths, isActiveTask, isDispatchPath, isOpenAsk, readTeam, summaryLines, tasksOf, teamDir } from "./team_file.mjs";

// 結果の節の、要約と変えたファイルの箇条書きのほかの行。中身の無い見出しと、雛形の括弧の行は除く。
function restLines(markdown) {
  const lines = markdown.replace(/\r\n/gu, "\n").split("\n");
  const s = lines.findIndex((l) => /^## 結果\s*$/u.test(l));
  if (s === -1) return [];
  const e = lines.findIndex((l, i) => i > s && /^## /u.test(l));
  const out = [];
  let name = "";
  let heading = null;
  for (const l of lines.slice(s + 1, e === -1 ? undefined : e)) {
    const h = l.match(/^### (.*?)\s*$/u);
    if (h !== null) {
      name = h[1];
      heading = l;
    } else if (l.trim() !== "" && !/^\s*(?:[-*]\s+)?（ワーカーが.*）$/u.test(l) && name !== "要約" && !(name === "変えたファイル" && /^\s*[-*]\s+/u.test(l))) {
      if (heading !== null) out.push(heading);
      heading = null;
      out.push(l.trimEnd());
    }
  }
  return out;
}

// git status --porcelain のパスの引用符とエスケープ（\343\201\202 など）を元に戻す。
function unquote(s) {
  if (!/^".*"$/u.test(s)) return s;
  const names = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, "\\": 92 };
  const bytes = [];
  const body = s.slice(1, -1);
  for (let i = 0; i < body.length; i++) {
    const m = body[i] === "\\" ? body.slice(i + 1).match(/^(?:([0-7]{3})|([abtnvfr"\\]))/u) : null;
    if (m === null) {
      const c = String.fromCodePoint(body.codePointAt(i));
      bytes.push(...Buffer.from(c));
      i += c.length - 1;
    } else {
      bytes.push(m[1] !== undefined ? parseInt(m[1], 8) : names[m[2]]);
      i += m[0].length;
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

// baselineStatus の行のパス。名前の変更の行（R  前 -> 後）は、両方を返す。
function pathsOfStatus(line) {
  const p = line.slice(3);
  const parts = /^[RC]|^.[RC]/u.test(line) ? p.match(/^("(?:[^"\\]|\\.)*"|.*?) -> (.*)$/u)?.slice(1) : undefined;
  return (parts ?? [p]).map(unquote);
}

// 今の git status で変わっているファイル。未追跡のディレクトリは、中のファイルに分ける。読めなければ null。
function changedNow(root, notice) {
  const r = spawnSync("git", ["status", "--porcelain", "-z", "--untracked-files=all"], { cwd: root, encoding: "utf8", shell: false, maxBuffer: 64 * 1024 * 1024 });
  if (r.error || r.status !== 0) {
    notice.push(!r.error && /not a git repository/iu.test(r.stderr ?? "") ? "gitのリポジトリでないので、unattributed を確かめていない" : "git status を実行できないので、unattributed を確かめていない");
    return [];
  }
  const items = r.stdout.split("\0").filter((x) => x !== "");
  const out = [];
  for (let i = 0; i < items.length; i++) {
    out.push(items[i].slice(3));
    // -z では、名前の変更とコピーの元のパスが、次の項目に入る。
    if (/^[RC]|^.[RC]/u.test(items[i])) out.push(items[++i]);
  }
  return out;
}

function main(argv) {
  if (argv.length !== 3 || argv.includes("")) {
    console.error("使い方: node team_review.mjs <ルート> <チームID> <タスクID>");
    return 1;
  }
  const [root, teamId, taskId] = argv;
  const read = (id) => readFileSync(join(teamDir(root, teamId), "tasks", `${id}.md`), "utf8");
  let team;
  let markdown;
  try {
    team = readTeam(root, teamId);
    markdown = read(taskId);
  } catch (err) {
    console.error(`読めない: ${err?.message ?? err}`);
    return 1;
  }
  const tasks = tasksOf(team);
  if (!tasks.some((t) => t.id === taskId)) {
    console.error(`タスク${taskId}が team.json に無い`);
    return 1;
  }
  const notice = [];
  const changed = changedPaths(root, markdown);
  const editable = editablePaths(root, markdown);
  if (changed.paths.length === 0 && changed.unparsed.length === 0 && !changed.none) notice.push("結果の節の「変えたファイル」に項目が無い");

  const finished = (t) => t.status === "done" || t.closed === true;
  const scopes = [...editable.paths];
  for (const t of tasks) {
    if (t.id === taskId || !(isActiveTask(t) || finished(t))) continue;
    try {
      scopes.push(...editablePaths(root, read(t.id)).paths);
    } catch {
      notice.push(`${t.id}のタスクのファイルを読めないので、その編集してよいファイルを unattributed から除いていない`);
    }
  }
  scopes.push(...(Array.isArray(team.baselineStatus) ? team.baselineStatus : []).flatMap(pathsOfStatus));

  const done = (id) => id === taskId || tasks.some((t) => t.id === id && finished(t));
  console.log(
    JSON.stringify({
      summary: summaryLines(markdown),
      rest: restLines(markdown),
      changed: changed.paths,
      outside: changed.paths.filter((p) => !isDispatchPath(p) && !editable.paths.some((e) => covers(e, p))),
      unparsed: [...changed.unparsed.map((line) => ({ section: "変えたファイル", line })), ...editable.unparsed.map((line) => ({ section: "編集してよいファイル", line }))],
      unattributed: changedNow(root, notice).filter((p) => !isDispatchPath(p) && !scopes.some((s) => covers(s, p))),
      asks: asksOf(team).filter((a) => isOpenAsk(a) && a.task === taskId).map((a) => ({ id: a.id, text: a.text ?? "" })),
      unblocked: tasks.filter((t) => t.status === "pending" && t.closed !== true && (t.dependsOn ?? []).includes(taskId) && t.dependsOn.every(done)).map((t) => t.id),
      notice,
    }),
  );
  return 0;
}

process.exitCode = main(process.argv.slice(2));
