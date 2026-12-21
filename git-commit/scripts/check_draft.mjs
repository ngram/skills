#!/usr/bin/env node
// コミットメッセージと PR の案を、textlint、綴り、書式の順にまとめて検査する。
// 依存パッケージは無く、Node.js 18 以降の標準機能だけで動く。案は書き換えない。
//
// 使い方: node check_draft.mjs <案のファイル> [--limit <1行目の桁数>] [--no-spacing] [--spell-check <ディレクトリ>]
//
//   textlint: リポジトリの直下に textlint の設定があるときに、直下の node_modules に入っている textlint で検査する。
//             設定が無ければ省く。設定があるのに textlint が入っていなければ、失敗とする
//   綴り:     spell-check の Skill の check_spelling.mjs files で検査する。Skill か typos が無ければ省く
//   書式:     check_message.mjs で検査する。textlint の設定が無ければ、日本語と英数字の間の空白も見る（--spacing）。
//             設定があれば、空白を入れるかどうかは textlint の設定に従う
//
// どれかで指摘があっても、残りの検査を行う。省いた検査は、理由とともに最後のまとめに出す。
// 終了コード: 指摘が無ければ0、あれば1、使い方の誤りか、どれかの検査の失敗は2。

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findScript, SkillPathError } from "./skill_paths.mjs";

const USAGE = `使い方: node check_draft.mjs <案のファイル> [オプション]

  --limit <桁数>              1行目の表示幅の上限（既定 72）
  --no-spacing                日本語と英数字の間の空白を指摘しない（空白を入れる書き方のリポジトリで使う）
  --spell-check <ディレクトリ>  spell-check の Skill のディレクトリ。省くと、git-commit の近くを探す

終了コード: 指摘が無ければ0、あれば1、使い方の誤りか、どれかの検査の失敗は2`;

const CHECK_MESSAGE = join(dirname(fileURLToPath(import.meta.url)), "check_message.mjs");
const TEXTLINT_CONFIG = /^\.textlintrc(?:\.(?:js|cjs|mjs|json|ya?ml))?$/u;
// check_spelling.mjs は、typos が無いときも終了コード0で終わるので、出力の文で見分ける。
const NO_TYPOS = "typosが見つからない";
// textlint は、設定の文法の誤りや、規則のパッケージが無いときも、この文を出して終了コード1で終わる。
const NO_RULES = "No rules found";

const OK = "問題なし";
const FOUND = "指摘あり";
const FAILED = "失敗";

function parseArgs(argv) {
  const opts = { file: null, limit: "72", spacing: true, spellCheck: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      if (++i >= argv.length) throw new Error(`${a} の値が無い`);
      return argv[i];
    };
    if (a === "-h" || a === "--help") return null;
    else if (a === "--limit") opts.limit = value();
    else if (a === "--no-spacing") opts.spacing = false;
    else if (a === "--spell-check") opts.spellCheck = value();
    else if (a.startsWith("-")) throw new Error(`知らないオプション: ${a}`);
    else if (opts.file !== null) throw new Error(`案のファイルは1つだけ指定する: ${a}`);
    else opts.file = a;
  }
  if (opts.file === null) throw new Error("案のファイルが指定されていない");
  if (!/^[1-9]\d*$/u.test(opts.limit)) throw new Error(`--limit が正の整数ではない: ${opts.limit}`);
  if (!existsSync(opts.file) || !statSync(opts.file).isFile()) throw new Error(`案のファイルが無い: ${opts.file}`);
  opts.file = resolve(opts.file);
  return opts;
}

// 今いるリポジトリの直下。リポジトリの外では、今のディレクトリ。
function projectRoot() {
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.replace(/\r?\n$/u, "") : process.cwd();
}

const readJson = (file) => JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/u, ""));

// textlint の設定。無ければ null。package.json の設定は、--config で渡さずに textlint に探させるので args を空にする。
function textlintConfig(root) {
  const name = readdirSync(root).filter((n) => TEXTLINT_CONFIG.test(n)).sort()[0];
  if (name) return { args: ["--config", join(root, name)] };
  try {
    if (readJson(join(root, "package.json")).textlint) return { args: [] };
  } catch {
    // package.json が無いか、読めない。
  }
  return null;
}

// 検査のスクリプトを起動し、出力をそのまま示して、結果を返す。
// Node.js は、捕まえられなかった例外でも終了コード1で終わるので、標準出力が空の1は失敗とみなす。
function run(script, args, cwd) {
  const r = spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.error) return { result: FAILED, reason: r.error.message, output: "" };
  if (r.stdout.trim()) console.log(r.stdout.trimEnd());
  if (r.stderr.trim()) console.log(r.stderr.trimEnd());
  if (r.status === 0) return { result: OK, output: r.stdout };
  if (r.status === 1 && r.stdout.trim()) return { result: FOUND, output: r.stdout };
  return { result: FAILED, reason: r.status === null ? `シグナル ${r.signal} で終了` : `終了コード ${r.status}`, output: r.stdout };
}

const skipped = (reason) => ({ result: "省略", reason });

function checkTextlint(root, config, file) {
  if (!config) return skipped("設定が無い");
  const dir = join(root, "node_modules", "textlint");
  let bin;
  try {
    const field = readJson(join(dir, "package.json")).bin;
    bin = join(dir, typeof field === "string" ? field : field.textlint);
  } catch {
    return { result: FAILED, reason: "設定があるのに、リポジトリの直下の node_modules に textlint が無い。依存パッケージを入れる" };
  }
  const r = run(bin, [...config.args, file], root);
  if (r.result === FOUND && r.output.includes(NO_RULES)) return { result: FAILED, reason: "textlint の規則を1つも読めていない。設定の文法と、規則のパッケージを確かめる" };
  return r;
}

function checkSpelling(found, file) {
  if (found.skipped) return skipped(found.skipped);
  const r = run(found.script, ["files", file]);
  return r.result === OK && r.output.includes(NO_TYPOS) ? skipped("typos が無い") : r;
}

function main(argv) {
  let opts;
  let speller;
  try {
    opts = parseArgs(argv);
    if (!opts) {
      console.log(USAGE);
      return 0;
    }
    speller = findScript("spell-check", "check_spelling.mjs", opts.spellCheck);
  } catch (e) {
    console.error(e instanceof SkillPathError ? e.message : `${e.message}\n${USAGE}`);
    return 2;
  }
  const root = projectRoot();
  const config = textlintConfig(root);
  const spacing = opts.spacing && !config ? ["--spacing"] : [];
  const checks = [
    ["textlint", () => checkTextlint(root, config, opts.file)],
    ["綴り", () => checkSpelling(speller, opts.file)],
    ["書式", () => run(CHECK_MESSAGE, [opts.file, opts.limit, ...spacing])],
  ];
  const lines = [];
  const results = [];
  for (const [name, check] of checks) {
    console.log(`== ${name}`);
    const { result, reason } = check();
    const line = reason ? `${result}（${reason}）` : result;
    if (reason) console.log(line);
    console.log("");
    results.push(result);
    lines.push(`${name}: ${line}`);
  }
  console.log(`== まとめ\n${lines.join("\n")}`);
  if (results.includes(FAILED)) return 2;
  return results.includes(FOUND) ? 1 : 0;
}

process.exitCode = main(process.argv.slice(2));
