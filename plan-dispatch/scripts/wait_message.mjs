#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ngram
//
// plan-dispatch の受信箱か送信箱（plan/.dispatch/copilot/inbox/、outbox/）に、メッセージのファイルが届くまで待つ。
// リーダー（Claude Code）と、Copilot のワーカーの両方が使う。依存パッケージは無く、Node.js 18 以降の標準機能だけで動く。
//
// 使い方: node wait_message.mjs <待つディレクトリ> <待つ時間の上限（秒）>
//
// - ディレクトリの直下にある .md のファイルのうち、最も古いもののパスを1行で出力して、終了コード0で終わる。
//   既にあれば、待たずにすぐ終わる
// - 「最も古い」は、ファイル名の順で決める。メッセージのファイル名は UTC の日時で始まり、名前の順が書いた順になるため。
//   更新日時は、同期フォルダー（Dropbox など）がコピーし直したときに変わることがあるので使わない
// - 書きかけのファイル（.tmp）と、処理済みのファイルを移す done/ の下は見ない
// - 上限までに届かなければ、終了コード2で終わる
// - ディレクトリが無いとき（待っている途中で消されたときを含む）と、引数が誤っているときは、終了コード1で終わる
//
// ディレクトリの一覧を、2秒ごとに読み直す。fs.watch は、同期フォルダーやネットワークドライブで変化を取りこぼすことがあるので使わない。

import { readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const USAGE = "使い方: node wait_message.mjs <待つディレクトリ> <待つ時間の上限（秒）>";
const INTERVAL_MS = 2000;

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

async function main(argv) {
  if (argv.length !== 2 || !/^\d+(\.\d+)?$/u.test(argv[1])) {
    console.error(USAGE);
    return 1;
  }
  const dir = resolve(argv[0]);
  const deadline = Date.now() + Number(argv[1]) * 1000;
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
      console.error(`上限の${argv[1]}秒までに、メッセージが届かなかった: ${dir}`);
      return 2;
    }
    await sleep(Math.min(INTERVAL_MS, left));
  }
}

process.exitCode = await main(process.argv.slice(2));
