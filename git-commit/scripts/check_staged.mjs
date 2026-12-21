#!/usr/bin/env node
// ステージした内容に、コミットすべきでないものが入っていないかを調べる。読み取りしかしない。
// 依存パッケージは無く、Node.js 18 以降の標準機能と git だけで動く。
//
// 使い方: node check_staged.mjs [--privacy-audit <ディレクトリ>] [-- <scan.mjs に渡すオプション>...]
//
//   パス:       ビルド成果物や個人の設定ファイルなど、ふつうは除外する場所のファイルを示す。消したファイルは見ない
//   秘密情報:   repo-privacy-audit の Skill の scan.mjs --staged で、足した行の秘密情報と個人情報を調べる。
//               Skill が無いか、--staged の無い古いバージョンなら省き、理由をまとめに出す
//
// 終了コード: 指摘が無ければ0、あれば1、使い方の誤りか git などの失敗は2。

import { spawnSync } from "node:child_process";
import { findScript } from "./skill_paths.mjs";

const USAGE = `使い方: node check_staged.mjs [--privacy-audit <ディレクトリ>] [-- <scan.mjs に渡すオプション>...]

  --privacy-audit <ディレクトリ>  repo-privacy-audit の Skill のディレクトリ。省くと、git-commit の近くを探す
  --                            この後ろを scan.mjs に渡す（例: -- --terms-file <語のファイル>）

終了コード: 指摘が無ければ0、あれば1、使い方の誤りか git などの失敗は2`;

// ふつうはコミットしない場所。どの深さにあっても当てる。
const EXCLUDED_DIR = /^(?:.*?\/)?(?:data|secrets|node_modules|dist|build)\//u;
const PERSONAL_FILE = /(?:^|\/)\.claude\/settings\.local\.json$/u;
const SHOWN_PER_DIR = 3;

function parseArgs(argv) {
  const opts = { privacyAudit: null, scanArgs: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") return null;
    if (a === "--") {
      opts.scanArgs = argv.slice(i + 1);
      break;
    }
    if (a !== "--privacy-audit") throw new Error(`知らない引数: ${a}`);
    if (++i >= argv.length) throw new Error(`${a} の値が無い`);
    opts.privacyAudit = argv[i];
  }
  return opts;
}

function stagedPaths() {
  const r = spawnSync("git", ["-c", "diff.relative=false", "diff", "--cached", "--name-only", "-z", "--diff-filter=d"], { encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.error) throw new Error(`git を起動できない: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`git diff --cached が失敗した: ${r.stderr.trim()}`);
  return r.stdout.split("\0").filter(Boolean);
}

// 除外すべきか確かめるファイルを、ディレクトリごとにまとめた行にする。node_modules のように数が多いものがあるためである。
function excludedLines(paths) {
  const groups = new Map();
  for (const p of paths) {
    const key = p.match(EXCLUDED_DIR)?.[0] ?? (PERSONAL_FILE.test(p) ? p : null);
    if (key !== null) groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  return [...groups.values()].flatMap((files) => [
    ...files.slice(0, SHOWN_PER_DIR),
    ...(files.length > SHOWN_PER_DIR ? [`  ほか ${files.length - SHOWN_PER_DIR} 件`] : []),
  ]);
}

const runNode = (args) => spawnSync(process.execPath, args, { encoding: "utf8", maxBuffer: 1 << 28 });

function scanSecrets(found, scanArgs) {
  if (found.skipped) return { result: `省略（${found.skipped}）` };
  const help = runNode([found.script, "--help"]);
  if (help.status !== 0) return { result: `失敗（scan.mjs --help が終了コード ${help.status}）`, failed: true };
  if (!help.stdout.includes("--staged")) return { result: "省略（repo-privacy-audit のバージョンが古く、--staged が無い）" };
  const r = runNode([found.script, "--staged", ...scanArgs]);
  const output = `${r.stdout ?? ""}${r.stderr ?? ""}`.trimEnd();
  if (output) console.log(output);
  if (r.status === 0) return { result: "問題なし" };
  // 捕まえられなかった例外でも終了コード1になるので、標準出力が空なら失敗とみなす。
  if (r.status === 1 && r.stdout.trim()) return { result: "指摘あり", found: true };
  return { result: `失敗（${r.error?.message ?? `終了コード ${r.status}`}）`, failed: true };
}

function main(argv) {
  let opts;
  let scanner;
  let paths;
  try {
    opts = parseArgs(argv);
    if (!opts) {
      console.log(USAGE);
      return 0;
    }
  } catch (e) {
    console.error(`${e.message}\n${USAGE}`);
    return 2;
  }
  try {
    scanner = findScript("repo-privacy-audit", "scan.mjs", opts.privacyAudit);
    paths = stagedPaths();
  } catch (e) {
    console.error(e.message);
    return 2;
  }
  if (!paths.length) {
    console.log("調べるファイルが無い（ステージしたファイルが無いか、消したファイルだけ）");
    return 0;
  }
  console.log("== 除外すべきか確かめるファイル");
  const excluded = excludedLines(paths);
  console.log(excluded.length ? excluded.join("\n") : "なし");
  console.log("\n== 秘密情報と個人情報");
  const scan = scanSecrets(scanner, opts.scanArgs);
  if (scan.result.includes("（")) console.log(scan.result);
  console.log(`\n== まとめ\nパス: ${excluded.length ? "指摘あり" : "問題なし"}\n秘密情報と個人情報: ${scan.result}`);
  if (scan.failed) return 2;
  return excluded.length || scan.found ? 1 : 0;
}

process.exitCode = main(process.argv.slice(2));
