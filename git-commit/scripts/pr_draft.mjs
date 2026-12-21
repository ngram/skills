#!/usr/bin/env node
// PR の案を作り、案からタイトルと本文を取り出す。PR は作らない。
// 依存パッケージは無く、Node.js 18 以降の標準機能と git だけで動く。
//
// 使い方:
//   node pr_draft.mjs make --base <ベースのブランチ> --out <案のファイル>
//     コミットが1つで PR のテンプレートが無ければ、コミットメッセージから末尾の Co-Authored-By の行を除いて案にする。
//     それ以外は、ファイルを書かずに終了コード3で終わる。案は、示したコミットとテンプレートを読んで書く
//   node pr_draft.mjs split <案のファイル>
//     1行目をタイトルとして表示し、3行目以降を <案の名前>.body.md に書く（gh pr create の --body-file に渡す）
//
// 終了コード: 0は成功、2は使い方の誤りか失敗、3は案を自分で書く必要があるとき。

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const USAGE = `使い方:
  node pr_draft.mjs make --base <ベースのブランチ> --out <案のファイル>
  node pr_draft.mjs split <案のファイル>

終了コード: 0は成功、2は使い方の誤りか失敗、3は案を自分で書く必要があるとき`;

const TEMPLATE_DIRS = ["", "docs", ".github"];
const TEMPLATE_FILE = /^pull_request_template\.(?:md|txt)$/iu;
const TEMPLATE_FOLDER = /^pull_request_template$/iu;
const CO_AUTHOR = /^co-authored-by:/iu;
// メッセージの末尾（トレーラーなど）の始まりを探すときに、ここで止まる行。箇条書き、見出し、コードブロック、字下げした行。
const BODY_LINE = /^(?:\s+\S|[-*+]\s|\d+\.\s|#|```|~~~)/u;

class UsageError extends Error {}

function git(args) {
  const r = spawnSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.error) throw new Error(`git を起動できない: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`git ${args[0]} が失敗した: ${r.stderr.trim()}`);
  return r.stdout;
}

const normalize = (text) => text.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n");

function entries(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

// PR のテンプレートの、リポジトリの直下からのパス。
function findTemplates(root) {
  return TEMPLATE_DIRS.flatMap((dir) => entries(join(root, dir)).flatMap((e) => {
    const path = dir ? `${dir}/${e.name}` : e.name;
    if (e.isFile() && TEMPLATE_FILE.test(e.name)) return [path];
    if (!e.isDirectory() || !TEMPLATE_FOLDER.test(e.name)) return [];
    return entries(join(root, path)).filter((f) => f.isFile() && /\.(?:md|txt)$/iu.test(f.name)).map((f) => `${path}/${f.name}`);
  }));
}

// メッセージの末尾の Co-Authored-By の行を除く。本文の中に例として書いた行は残す。
function withoutCoAuthors(message) {
  const lines = normalize(message).trimEnd().split("\n");
  let start = lines.length;
  while (start > 1 && !BODY_LINE.test(lines[start - 1])) start -= 1;
  const tail = lines.slice(start);
  if (!tail.some((l) => CO_AUTHOR.test(l))) return lines.join("\n");
  const kept = tail.filter((l) => !CO_AUTHOR.test(l)).join("\n").replace(/\n{3,}/gu, "\n\n");
  return `${lines.slice(0, start).join("\n")}\n${kept}`.trimEnd();
}

function make(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 2) {
    const name = { "--base": "base", "--out": "out" }[argv[i]];
    if (!name) throw new UsageError(`知らない引数: ${argv[i]}`);
    if (!argv[i + 1]) throw new UsageError(`${argv[i]} の値が無い`);
    opts[name] = argv[i + 1];
  }
  if (!opts.base || !opts.out) throw new UsageError("--base と --out が要る");
  if (opts.base.startsWith("-")) throw new UsageError(`ベースのブランチの名前ではない: ${opts.base}`);

  const root = git(["rev-parse", "--show-toplevel"]).replace(/\r?\n$/u, "");
  const templates = findTemplates(root);
  const range = `${opts.base}..HEAD`;
  const commits = git(["log", "--encoding=UTF-8", "--no-show-signature", "--no-color", "--format=%h %s", range, "--"]).split("\n").filter(Boolean);
  if (!commits.length) throw new Error(`${range} にコミットが無い`);
  console.log(`コミット（${range}、${commits.length}件）:`);
  for (const c of commits) console.log(`  ${c}`);

  const reasons = [];
  if (commits.length > 1) reasons.push("コミットが複数ある");
  if (templates.length) reasons.push("PR のテンプレートがある");
  if (reasons.length) {
    console.log(`\n案は作っていない（${reasons.join("、")}）。差分の全体を読んで、案を書く`);
    for (const t of templates) console.log(`テンプレート: ${t}`);
    return 3;
  }

  const draft = withoutCoAuthors(git(["log", "-1", "--encoding=UTF-8", "--no-show-signature", "--no-color", "--format=%B", "HEAD", "--"]));
  try {
    writeFileSync(opts.out, `${draft}\n`, { flag: "wx" });
  } catch (e) {
    if (e.code === "EEXIST") throw new Error(`既にあるファイルは上書きしない。別の名前を渡す: ${opts.out}`);
    throw e;
  }
  console.log(`\n案: ${opts.out}`);
  if (!draft.includes("\n")) console.log("コミットメッセージに本文が無いので、タイトルだけを書いた。本文を書き足す");
  return 0;
}

function split(argv) {
  if (argv.length !== 1) throw new UsageError("案のファイルを1つ指定する");
  const [file] = argv;
  if (!existsSync(file)) throw new Error(`案のファイルが無い: ${file}`);
  const lines = normalize(readFileSync(file, "utf8")).split("\n");
  const title = lines[0].trim();
  if (!title) throw new Error("1行目（タイトル）が空");
  if (lines.length > 1 && lines[1].trim()) throw new Error("2行目が空行ではない。1行目にタイトル、空行の次に本文を書く");
  const body = lines.slice(2).join("\n").trimEnd();
  const out = `${file.replace(/\.md$/iu, "")}.body.md`;
  writeFileSync(out, body ? `${body}\n` : "");
  console.log(`タイトル: ${title}`);
  console.log(`本文: ${out}${body ? "" : "（空）"}`);
  return 0;
}

function main(argv) {
  const [command, ...rest] = argv;
  if (command === "-h" || command === "--help") {
    console.log(USAGE);
    return 0;
  }
  try {
    if (command === "make") return make(rest);
    if (command === "split") return split(rest);
    throw new UsageError(command ? `知らない操作: ${command}` : "操作が指定されていない");
  } catch (e) {
    console.error(e instanceof UsageError ? `${e.message}\n${USAGE}` : e.message);
    return 2;
  }
}

process.exitCode = main(process.argv.slice(2));
