#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ngram
//
// plan-dispatch の受信箱か送信箱（plan/.dispatch/copilot/inbox/、outbox/）に、メッセージのファイルが届くまで待つ。
// リーダー（Claude Code）と、Copilot のワーカーの両方が使う。依存パッケージは無く、Node.js 18 以降の標準機能だけで動く。
//
// 使い方: node wait_message.mjs <待つディレクトリ> <待つ時間の上限（秒）> [--mark]
//
// - ディレクトリの直下にある .md のファイルのうち、最も古いもののパスを1行で出力して、終了コード0で終わる。
//   既にあれば、待たずにすぐ終わる
// - 「最も古い」は、ファイル名の順で決める。メッセージのファイル名は UTC の日時で始まり、名前の順が書いた順になるため。
//   更新日時は、同期フォルダー（Dropbox など）がコピーし直したときに変わることがあるので使わない
// - 書きかけのファイル（.tmp）と、処理済みのファイルを移す done/ の下は見ない
// - 上限までに届かなければ、終了コード2で終わる
// - ディレクトリが無いとき（待っている途中で消されたときを含む）と、引数が誤っているときは、終了コード1で終わる
// - --mark を付けると、待っている間だけ、待つディレクトリに印のファイル .waiting.json を置く。リーダーが送信箱を待つときに付け、
//   VS Code の再起動などで待機が止まったことを、copilot_status.mjs が見分けられるようにする。Copilot は付けない
//   （Copilot の手順では、このコマンドはファイルの一覧を読むだけで、ほかのファイルを変えないとしているため）
//   - 中身：{"pid":<プロセスID>,"startedAt":"<開始の日時>","heartbeatAt":"<最後に書いた日時>","limitSeconds":<上限>}
//   - heartbeatAt を10秒ごとに書き直す。プロセスIDが、待機の終わったあとに別のプロセスに使い回されても、
//     heartbeatAt が古ければ止まったと見分けられるようにするため
//   - 終わるとき（届いた、上限、ディレクトリが無い、SIGINT、SIGTERM）に消す。ただし、中身の pid が自分のときだけ消す
//     （あとから始めた別の待機が書き直した印を消さないため）。強制終了で消せなかった印は、heartbeatAt で古いと分かる
//
// ディレクトリの一覧を、2秒ごとに読み直す。fs.watch は、同期フォルダーやネットワークドライブで変化を取りこぼすことがあるので使わない。

import { readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const USAGE = "使い方: node wait_message.mjs <待つディレクトリ> <待つ時間の上限（秒）> [--mark]";
const INTERVAL_MS = 2000;
const HEARTBEAT_MS = 10000;
const MARK = ".waiting.json";

// 届いているメッセージのうち、最も古いもののパス。無ければ null。ディレクトリが無ければ例外を投げる。
function oldest(dir) {
  const names = readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".md"))
    .map((e) => e.name)
    .sort();
  return names.length > 0 ? join(dir, names[0]) : null;
}

function isDirectory(dir) {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 印のファイル。書けなくても待機は続ける（印は、止まったことを見分けるための補助なので）。
function markWriter(dir, limitSeconds) {
  const file = join(dir, MARK);
  const startedAt = new Date().toISOString();
  let last = 0;
  const write = () => {
    try {
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ pid: process.pid, startedAt, heartbeatAt: new Date().toISOString(), limitSeconds }));
      renameSync(tmp, file);
      last = Date.now();
    } catch {
      // 書けなければ、次の機会に書き直す。
    }
  };
  const remove = () => {
    try {
      if (JSON.parse(readFileSync(file, "utf8")).pid === process.pid) unlinkSync(file);
    } catch {
      // 無いか読めなければ、何もしない。
    }
  };
  return { write, remove, beat: () => Date.now() - last >= HEARTBEAT_MS && write() };
}

async function main(argv) {
  const mark = argv.includes("--mark");
  const args = argv.filter((a) => a !== "--mark");
  if (args.length !== 2 || !/^\d+(\.\d+)?$/u.test(args[1])) {
    console.error(USAGE);
    return 1;
  }
  const dir = resolve(args[0]);
  const deadline = Date.now() + Number(args[1]) * 1000;
  const marker = mark && isDirectory(dir) ? markWriter(dir, Number(args[1])) : null;
  if (marker !== null) {
    marker.write();
    const stop = () => {
      marker.remove();
      process.exit(130);
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  }
  try {
    for (;;) {
      if (!isDirectory(dir)) {
        console.error(`ディレクトリが無い: ${dir}`);
        return 1;
      }
      let found;
      try {
        found = oldest(dir);
      } catch {
        console.error(`ディレクトリを読めない: ${dir}`);
        return 1;
      }
      if (found !== null) {
        console.log(found);
        return 0;
      }
      const left = deadline - Date.now();
      if (left <= 0) {
        console.error(`上限の${args[1]}秒までに、メッセージが届かなかった: ${dir}`);
        return 2;
      }
      marker?.beat();
      await sleep(Math.min(INTERVAL_MS, left));
    }
  } finally {
    marker?.remove();
  }
}

process.exitCode = await main(process.argv.slice(2));
