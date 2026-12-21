#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ngram
//
// plan-dispatch のワーカーが、リーダーに報告（done か blocked）を送る前に実行する検査のスクリプト。
// 結果の節と一言の書き方を確かめ、宛先と、送るメッセージを出力する。ファイルは読むだけで、何も書かない。
// 依存パッケージは無く、Node.js 18 以降の標準機能だけで動く。
//
// 使い方: node worker_report.mjs <タスクのファイル> <done|blocked> <一言>
//
// team_update.mjs の create が、team_file.mjs と一緒にチームのディレクトリへコピーする。ワーカーは、そのコピーを実行する。
//
// 出力：1行目に JSON（to はリーダーのセッション名、ref はその参照、notice は知らせること）、続けて送るメッセージの2行。
// 終了コード：0は送ってよい、1は引数の誤りかファイルを読めない（検査をせず、今までの手順で送る）、2は書き方の誤り（すべての理由を標準エラーに出す）。

import { readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { NOTE_MAX, SUMMARY_MAX, changedPaths, covers, editablePaths, isActiveTask, isDispatchPath, len, readTeam, summaryLines, tasksOf, workersOf } from "./team_file.mjs";

const USAGE = "使い方: node worker_report.mjs <タスクのファイル> <done|blocked> <一言>";

function main(argv) {
  const [file, kind, word] = argv;
  const path = resolve(file ?? "");
  const taskId = basename(path, ".md");
  const dir = dirname(dirname(path));
  const root = resolve(dir, "..", "..", "..");
  if (argv.length !== 3 || !["done", "blocked"].includes(kind) || !/^T\d+$/u.test(taskId) || basename(dirname(path)) !== "tasks") {
    console.error(USAGE);
    return 1;
  }
  let markdown;
  let team;
  try {
    markdown = readFileSync(path, "utf8");
    team = readTeam(root, basename(dir));
    if (typeof team.leader !== "string" || team.leader === "") throw new Error("team.json に leader が無い");
  } catch (err) {
    console.error(`検査できない: ${err?.message ?? err}`);
    return 1;
  }

  const errors = [];
  const notice = [];
  if (word.trim() === "") errors.push("一言が空");
  if (/[\r\n]/u.test(word)) errors.push("一言が2行以上ある。1行で書く");
  if (len(word) > NOTE_MAX) errors.push(`一言（${len(word)}文字）が長い。${NOTE_MAX}文字以内にする`);

  const summary = summaryLines(markdown);
  if (summary.length === 0) errors.push("「結果」の節の「### 要約」が空");
  if (summary.length > SUMMARY_MAX) errors.push(`要約が${summary.length}行ある。${SUMMARY_MAX}行以内にする`);

  const changed = changedPaths(root, markdown);
  if (kind === "done") {
    if (changed.paths.length === 0 && changed.unparsed.length === 0 && !changed.none) errors.push("「### 変えたファイル」に項目が無い。1行に1ファイルを箇条書きで書く。変えていなければ「- なし」と書く");
    for (const l of changed.unparsed) errors.push(`「### 変えたファイル」の行から、パスを読み取れない（${l}）。1行に1ファイルを、\`src/a.mjs\` の形で書く`);
  }

  const task = tasksOf(team).find((t) => t.id === taskId);
  if (task === undefined || !isActiveTask(task)) errors.push(`${taskId}は、担当中のタスクでない（${task === undefined ? "team.json に無い" : task.closed === true ? "closed" : task.status}）。タスクIDを確かめる`);
  else {
    const mine = process.env.CLAUDE_CODE_SESSION_ID;
    const owner = workersOf(team).find((w) => w.id === task.worker)?.sessionId;
    if (mine && owner && mine !== owner) errors.push(`${taskId}の担当は${task.worker}で、記録されたセッションのIDがこのセッションと違う。タスクIDを確かめる。正しければ、検査をせずに報告を送る`);
  }

  // 編集してよいファイルには文章の指定もあるので、範囲の外の可能性は知らせるだけにする。
  const editable = editablePaths(root, markdown);
  const outside = changed.paths.filter((p) => !isDispatchPath(p) && !editable.paths.some((e) => covers(e, p)));
  if (outside.length > 0) notice.push(`編集してよいファイルに無い可能性がある：${outside.join("、")}`);

  if (errors.length > 0) {
    console.error(errors.map((e) => `- ${e}`).join("\n"));
    return 2;
  }
  console.log(JSON.stringify({ to: team.leader, ref: team.leaderRef ?? "", notice }));
  console.log(`plan-dispatch ${basename(dir)} ${kind} ${taskId}`);
  console.log(word);
  return 0;
}

process.exitCode = main(process.argv.slice(2));
