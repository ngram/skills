#!/usr/bin/env node
// Skill が書いた Markdown を、markdownlint の規則のうち、文の意味を変えずに機械的に直せるものに沿わせる。
// 依存パッケージは無く、Node.js 18 以降の標準機能だけで動く。
// plan-create のものが元で、plan-review と readme-writing にはファイルごとコピーしている（tests/copies.test.mjs が一致を確かめる）。
//
// 使い方: node check_markdown.mjs [--fix] <ファイル>...
//
//   規則の選び方: ファイルのあるリポジトリの直下に markdownlint-cli2 の設定があり、直下の node_modules に
//                 markdownlint-cli2 が入っていれば、それで検査する。設定があるのに本体が無ければ、同梱の規則で検査し、
//                 リポジトリの規則では検査していないことを示す。設定が無いか、リポジトリの外なら、同梱の規則で検査する
//   同梱の規則:   直すもの（--fix のとき）は MD012、MD022、MD031、MD032、MD047、MD058、MD060（表の区切りの行）。
//                 示すだけのもの（モデルが直す）は MD040（コードブロックの言語）と MD034（裸の URL）。
//                 コードブロック、インラインコード、frontmatter、HTML のコメントの中と、番号付きの箇条書きの番号は変えない
//
// 終了コード: 残った指摘が無ければ0、あれば1、使い方の誤り、ファイルを読めない、markdownlint-cli2 が2で終わったときは2。

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const USAGE = `使い方: node check_markdown.mjs [--fix] <ファイル>...

  --fix   直せる指摘を直して、ファイルを書き換える。付けなければ、指摘を示すだけで書き換えない

終了コード: 残った指摘が無ければ0、あれば1、使い方の誤りか、検査の失敗は2`;

// markdownlint-cli2 が読む設定ファイル。package.json の markdownlint-cli2 のキーは、自分では探さないので --config で渡す。
const CONFIG_FILES = [
  ".markdownlint-cli2.jsonc",
  ".markdownlint-cli2.yaml",
  ".markdownlint-cli2.cjs",
  ".markdownlint-cli2.mjs",
  ".markdownlint.jsonc",
  ".markdownlint.json",
  ".markdownlint.yaml",
  ".markdownlint.yml",
  ".markdownlint.cjs",
  ".markdownlint.mjs",
];
const CLI = "markdownlint-cli2";

const MESSAGES = {
  MD012: "連続する空行",
  MD022: "見出しの前後に空行が無い",
  MD031: "コードブロックの前後に空行が無い",
  MD032: "箇条書きの前後に空行が無い",
  MD034: "裸のURL。リンクにするか、山括弧で囲む",
  MD040: "コードブロックに言語が無い。中身に合わせて text、bash などを書く",
  MD047: "ファイルの末尾が改行1つで終わっていない",
  MD058: "表の前後に空行が無い",
  MD060: "表の区切りの行の、| の前後の空白が見出しの行と違う",
  MD060_UNFIXABLE: "表の行の、| の前後の空白がそろっていない。見出しの行に空白が無い表は直さない",
};

function parseArgs(argv) {
  const opts = { fix: false, files: [] };
  for (const a of argv) {
    if (a === "-h" || a === "--help") return null;
    if (a === "--fix") opts.fix = true;
    else if (a.startsWith("-")) throw new Error(`知らないオプション: ${a}`);
    else opts.files.push(a);
  }
  if (opts.files.length === 0) throw new Error("ファイルが指定されていない");
  return opts;
}

// ---- 行の分類 ----

const isBlank = (line) => /^\s*$/u.test(line);
const indentOf = (line) => {
  let n = 0;
  for (const c of line) {
    if (c === " ") n += 1;
    else if (c === "\t") n += 4 - (n % 4);
    else break;
  }
  return n;
};
const FENCE = /^(\s*)(`{3,}|~{3,})(.*)$/u;
const ATX = /^ {0,3}#{1,6}(?:[ \t]|$)/u;
const LIST = /^(\s*)([-*+]|(\d{1,9})[.)])([ \t]+|$)/u;
const QUOTE = /^ {0,3}>/u;
const COMMENT = /^ {0,3}<!--/u;
const HTML = /^ {0,3}<[A-Za-z/?!]/u;
const BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/u;
const SETEXT = /^ {0,3}(?:=+|-+)[ \t]*$/u;
const DELIMITER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/u;

function fenceOpen(line) {
  const m = line.match(FENCE);
  if (!m) return null;
  if (m[2][0] === "`" && m[3].includes("`")) return null;
  return { char: m[2][0], length: m[2].length, info: m[3].trim() };
}

function fenceEnd(lines, start, fence) {
  const close = new RegExp(`^\\s*${fence.char === "`" ? "`" : "~"}{${fence.length},}\\s*$`, "u");
  for (let k = start + 1; k < lines.length; k++) if (close.test(lines[k])) return k;
  return lines.length - 1;
}

// 区切られていない | で、行を分ける（\| は区切りではない）。
function pipes(text) {
  const at = [];
  for (let k = 0; k < text.length; k++) {
    if (text[k] === "\\") k++;
    else if (text[k] === "|") at.push(k);
  }
  return at;
}

function cells(row) {
  const text = row.trim();
  const at = pipes(text);
  const bounds = [-1, ...at, text.length];
  const out = [];
  for (let k = 0; k + 1 < bounds.length; k++) out.push(text.slice(bounds[k] + 1, bounds[k + 1]));
  if (text.startsWith("|")) out.shift();
  if (text.endsWith("|") && !text.endsWith("\\|")) out.pop();
  return out;
}

const isTableStart = (lines, i) =>
  i + 1 < lines.length && lines[i].includes("|") && DELIMITER.test(lines[i + 1]) && lines[i + 1].includes("|") && cells(lines[i]).length === cells(lines[i + 1]).length;

// 表の行の | の前後の空白の形。spaced（すべての | の内側に空白）、tight（どれにも無い）、mixed。
function pipeStyle(row) {
  const text = row.trim();
  let spaced = 0;
  let tight = 0;
  for (const p of pipes(text)) {
    for (const q of [p - 1, p + 1]) {
      if (q < 0 || q >= text.length) continue;
      if (/\s/u.test(text[q])) spaced++;
      else tight++;
    }
  }
  if (tight === 0) return "spaced";
  return spaced === 0 ? "tight" : "mixed";
}

function spacedDelimiter(row) {
  const indent = row.match(/^\s*/u)[0];
  const text = row.trim();
  const body = cells(row)
    .map((c) => c.trim())
    .map((c) => `${c.startsWith(":") ? ":" : ""}---${c.length > 1 && c.endsWith(":") ? ":" : ""}`)
    .join(" | ");
  return `${indent}${text.startsWith("|") ? "| " : ""}${body}${text.endsWith("|") ? " |" : ""}`;
}

// 行ごとに、種類（kind）、同じかたまりの番号（block）、最上位の箇条書きの番号（list、箇条書きの外は -1）を決める。
// CommonMark の完全な解析ではなく、Skill が書く Markdown で足りる範囲の見分け方にとどめる。
function classify(lines) {
  const n = lines.length;
  const kind = new Array(n).fill("blank");
  const block = new Array(n).fill(-1);
  const list = new Array(n).fill(-1);
  const fenceInfo = new Map();
  let id = 0;
  let i = 0;
  if (n > 0 && /^---\s*$/u.test(lines[0])) {
    let j = 1;
    while (j < n && !/^(?:---|\.\.\.)\s*$/u.test(lines[j])) j++;
    if (j < n) {
      for (let k = 0; k <= j; k++) [kind[k], block[k]] = ["front", id];
      id++;
      i = j + 1;
    }
  }
  let listId = -1;
  let listType = null;
  const mark = (from, to, k, b, l) => {
    for (let x = from; x <= to; x++) [kind[x], block[x], list[x]] = [k, b, l];
  };
  // 箇条書きの中か。字下げのある行は項目の続き、字下げの無い行は箇条書きの外とみなす。
  const inside = (line) => listId >= 0 && indentOf(line) >= 2;
  const leaveIfOutside = (line) => {
    if (!inside(line)) listId = -1;
  };
  while (i < n) {
    const line = lines[i];
    const prev = i > 0 ? kind[i - 1] : "blank";
    if (isBlank(line)) {
      kind[i] = "blank";
      if (listId >= 0) {
        let k = i + 1;
        while (k < n && isBlank(lines[k])) k++;
        const m = k < n ? lines[k].match(LIST) : null;
        const sibling = m && indentOf(m[1]) <= 1 && markerType(m) === listType;
        if (k < n && (indentOf(lines[k]) >= 2 || sibling)) list[i] = listId;
        else listId = -1;
      }
      i++;
      continue;
    }
    const fence = fenceOpen(line);
    if (fence) {
      leaveIfOutside(line);
      const j = fenceEnd(lines, i, fence);
      mark(i, j, "fence", id++, listId);
      fenceInfo.set(i, fence.info);
      i = j + 1;
      continue;
    }
    if (COMMENT.test(line)) {
      leaveIfOutside(line);
      let j = i;
      const start = line.indexOf("<!--") + 4;
      if (!line.slice(start).includes("-->")) {
        j = i + 1;
        while (j < n && !lines[j].includes("-->")) j++;
        if (j >= n) j = n - 1;
      }
      mark(i, j, "comment", id++, listId);
      i = j + 1;
      continue;
    }
    if (HTML.test(line) && prev !== "para") {
      leaveIfOutside(line);
      let j = i;
      while (j + 1 < n && !isBlank(lines[j + 1])) j++;
      mark(i, j, "html", id++, listId);
      i = j + 1;
      continue;
    }
    if (ATX.test(line) || (inside(line) && ATX.test(line.trimStart()))) {
      leaveIfOutside(line);
      mark(i, i, "heading", id++, listId);
      i++;
      continue;
    }
    if (SETEXT.test(line) && prev === "para" && list[i - 1] < 0) {
      kind[i - 1] = "heading";
      mark(i, i, "heading", block[i - 1], -1);
      i++;
      continue;
    }
    if (BREAK.test(line)) {
      leaveIfOutside(line);
      mark(i, i, "break", id++, listId);
      i++;
      continue;
    }
    if (QUOTE.test(line)) {
      leaveIfOutside(line);
      let j = i;
      while (j + 1 < n && !isBlank(lines[j + 1]) && (QUOTE.test(lines[j + 1]) || plainText(lines, j + 1))) j++;
      mark(i, j, "quote", id++, listId);
      i = j + 1;
      continue;
    }
    if (isTableStart(lines, i)) {
      leaveIfOutside(line);
      let j = i + 1;
      while (j + 1 < n && !isBlank(lines[j + 1]) && plainText(lines, j + 1)) j++;
      mark(i, j, "table", id++, listId);
      i = j + 1;
      continue;
    }
    const m = line.match(LIST);
    if (m) {
      const indent = indentOf(m[1]);
      const empty = m[4] === "";
      // 段落の途中では、1以外から始まる番号と、空の項目は、箇条書きを始めない（段落の続きになる）。
      const interrupts = !(prev === "para" && list[i - 1] < 0 && ((m[3] !== undefined && Number(m[3]) !== 1) || empty));
      if (listId < 0 && indent <= 3 && interrupts) {
        listId = id++;
        listType = markerType(m);
      } else if (listId >= 0 && indent <= 1 && markerType(m) !== listType) {
        listId = id++;
        listType = markerType(m);
      }
      if (listId >= 0) {
        const b = id++;
        mark(i, i, "item", b, listId);
        // 項目の行で始まるコードブロック（- ```text）。
        const inner = fenceOpen(line.slice(m[0].length));
        if (inner) {
          const j = fenceEnd(lines, i, inner);
          mark(i + 1, j, "fence", b, listId);
          fenceInfo.set(i, inner.info);
          i = j + 1;
          continue;
        }
        i++;
        continue;
      }
    }
    // 段落の行。箇条書きの直後の行は、字下げが無くても項目の続き（遅延継続行）として扱う。
    if (listId >= 0 && (prev !== "blank" || inside(line))) {
      mark(i, i, "para", prev === "para" ? block[i - 1] : id++, listId);
    } else if (prev === "blank" && indentOf(line) >= 4) {
      let j = i;
      while (j + 1 < n && (isBlank(lines[j + 1]) || indentOf(lines[j + 1]) >= 4)) j++;
      while (isBlank(lines[j])) j--;
      mark(i, j, "code", id++, -1);
      i = j + 1;
      continue;
    } else if (prev === "para" || prev === "quote" || prev === "table") {
      mark(i, i, prev, block[i - 1], -1);
    } else {
      mark(i, i, "para", id++, -1);
    }
    i++;
  }
  return { kind, block, list, fenceInfo };

  function markerType(match) {
    return match[3] === undefined ? match[2] : match[2].slice(-1);
  }
}

// 段落を続ける行か（ほかのかたまりを始めない行か）。
function plainText(lines, i) {
  const line = lines[i];
  return !(fenceOpen(line) || ATX.test(line) || QUOTE.test(line) || COMMENT.test(line) || HTML.test(line) || BREAK.test(line) || LIST.test(line));
}

// ---- 検査 ----

// インラインコード、リンクの行き先、山括弧の URL、HTML のタグを空白に置き換えて、裸の URL だけを探せるようにする。
function maskInline(text) {
  let out = text.replace(/(`+)([\s\S]*?[^`])\1(?!`)/gu, (s) => " ".repeat(s.length));
  out = out.replace(/\[[^\]]*\]\([^)]*\)/gu, (s) => " ".repeat(s.length));
  out = out.replace(/^\s*\[[^\]]+\]:\s*\S+.*$/u, (s) => " ".repeat(s.length));
  out = out.replace(/<[^<>\s]+>/gu, (s) => " ".repeat(s.length));
  out = out.replace(/<[A-Za-z][^<>]*>/gu, (s) => " ".repeat(s.length));
  return out;
}

const BARE_URL = /(?<![A-Za-z])https?:\/\/[^\s<>]+|(?<![^\s*_~(])www\.[^\s<>]+|(?<![\w.+/-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gu;

function analyze(lines) {
  const { kind, block, list, fenceInfo } = classify(lines);
  const issues = [];
  const insert = new Map();
  const add = (rule, line, fix, detail = null, message = null) => issues.push({ rule, line, fix, detail, message });

  for (let i = 0; i + 1 < lines.length; i++) {
    const a = i;
    const b = i + 1;
    if (kind[a] === "blank" || kind[b] === "blank" || kind[a] === "front") continue;
    const same = block[a] === block[b];
    let rule = null;
    if (!same && (kind[a] === "heading" || kind[b] === "heading")) rule = "MD022";
    else if (!same && (kind[a] === "fence" || kind[b] === "fence")) rule = "MD031";
    else if (!same && (kind[a] === "table" || kind[b] === "table")) rule = "MD058";
    else if (list[a] !== list[b]) rule = "MD032";
    if (rule && !insert.has(b)) {
      insert.set(b, rule);
      // 指摘の行は、見出し、コードブロック、表、箇条書きの側の行にする（markdownlint と同じ）。
      const own = { MD022: kind[a] === "heading", MD031: kind[a] === "fence", MD058: kind[a] === "table", MD032: list[a] >= 0 }[rule];
      add(rule, own ? a : b, { insertBefore: b });
    }
  }

  for (let i = 1; i < lines.length; i++) {
    if (kind[i] === "blank" && isBlank(lines[i]) && kind[i - 1] === "blank" && isBlank(lines[i - 1]) && i < lastContent(lines)) {
      add("MD012", i, { remove: i });
    }
  }

  for (let i = 0; i < lines.length; i++) {
    if (kind[i] !== "table" || (i > 0 && kind[i - 1] === "table" && block[i - 1] === block[i])) continue;
    let j = i;
    while (j + 1 < lines.length && kind[j + 1] === "table" && block[j + 1] === block[i]) j++;
    const styles = [];
    for (let k = i; k <= j; k++) styles.push(pipeStyle(lines[k]));
    if (styles.every((s) => s === "spaced") || styles.every((s) => s === "tight")) continue;
    const rows = styles.filter((_, k) => k !== 1);
    if (rows.every((s) => s === "spaced")) {
      add("MD060", i + 1, { replace: i + 1, text: spacedDelimiter(lines[i + 1]) });
    } else {
      const want = styles[0] === "mixed" ? null : styles[0];
      const bad = styles.findIndex((s) => s !== want);
      add("MD060", i + Math.max(bad, 0), null, null, MESSAGES.MD060_UNFIXABLE);
    }
  }

  for (const [i, info] of fenceInfo) if (info === "") add("MD040", i, null);

  for (let i = 0; i < lines.length; i++) {
    if (!["para", "item", "heading", "table", "quote"].includes(kind[i])) continue;
    for (const m of maskInline(lines[i]).matchAll(BARE_URL)) add("MD034", i, null, m[0]);
  }

  const last = lastContent(lines);
  if (last >= 0 && (last !== lines.length - 2 || lines[lines.length - 1] !== "")) {
    add("MD047", last, { trailing: last });
  }

  return issues.sort((x, y) => x.line - y.line);
}

// 中身のある最後の行（無ければ -1）。lines は改行で分けたもので、末尾が改行なら最後の要素は空文字列になる。
function lastContent(lines) {
  let k = lines.length - 1;
  while (k >= 0 && isBlank(lines[k])) k--;
  return k;
}

function applyFixes(lines, issues) {
  const insert = new Set();
  const remove = new Set();
  const replace = new Map();
  let trailing = null;
  for (const { fix } of issues) {
    if (!fix) continue;
    if (fix.insertBefore !== undefined) insert.add(fix.insertBefore);
    if (fix.remove !== undefined) remove.add(fix.remove);
    if (fix.replace !== undefined) replace.set(fix.replace, fix.text);
    if (fix.trailing !== undefined) trailing = fix.trailing;
  }
  const out = [];
  const end = trailing === null ? lines.length - 1 : trailing;
  for (let i = 0; i <= end; i++) {
    if (insert.has(i)) out.push("");
    if (remove.has(i)) continue;
    out.push(replace.has(i) ? replace.get(i) : lines[i]);
  }
  if (trailing !== null) out.push("");
  return out;
}

const describe = (issue) => `${issue.line + 1}: ${issue.rule} ${issue.message ?? MESSAGES[issue.rule]}${issue.detail ? `（${issue.detail}）` : ""}`;

// 同梱の規則で検査し、--fix なら直す。直した規則ごとの数と、残った指摘を返す。
function checkBundled(text, fix) {
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const body = bom ? text.slice(1) : text;
  const eol = /\r\n/u.test(body) ? "\r\n" : "\n";
  let lines = body.split(/\r?\n/u);
  if (body === "") return { text, fixed: {}, remaining: [] };
  const fixed = {};
  if (fix) {
    for (let pass = 0; pass < 5; pass++) {
      const issues = analyze(lines).filter((x) => x.fix);
      if (issues.length === 0) break;
      for (const x of issues) fixed[x.rule] = (fixed[x.rule] ?? 0) + 1;
      lines = applyFixes(lines, issues);
    }
  }
  const remaining = analyze(lines);
  return { text: bom + lines.join(eol), fixed, remaining };
}

// ---- リポジトリの markdownlint-cli2 ----

// リポジトリの直下。ファイルのパスと比べるので、実際のパスにそろえる（Windows の8.3形式の短い名前と、シンボリックリンクを解く）。
function repoRoot(dir) {
  const r = spawnSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (r.status !== 0) return null;
  const root = r.stdout.replace(/\r?\n$/u, "");
  try {
    return realpathSync.native(root);
  } catch {
    return root;
  }
}

const readJson = (file) => JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/u, ""));

// 直下の設定。無ければ null。
function repoConfig(root) {
  const name = CONFIG_FILES.find((f) => existsSync(join(root, f)));
  if (name) return { name, args: [] };
  try {
    if (readJson(join(root, "package.json"))[CLI] !== undefined) {
      return { name: `package.json の ${CLI}`, args: ["--config", "package.json", "--configPointer", `/${CLI}`] };
    }
  } catch {
    // package.json が無いか、読めない。
  }
  return null;
}

function repoCli(root) {
  try {
    const dir = join(root, "node_modules", CLI);
    const field = readJson(join(dir, "package.json")).bin;
    const bin = join(dir, typeof field === "string" ? field : field[CLI]);
    return existsSync(bin) ? bin : null;
  } catch {
    return null;
  }
}

// 変わった行を、元の行の番号と新しい行の番号で示す。
function changedLines(before, after) {
  const a = before.split(/\r?\n/u);
  const b = after.split(/\r?\n/u);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);
  if (x.length * y.length > 4_000_000) return [`${head + 1}行目から後が変わった（変わった行が多いので、git diff で確かめる）`];
  const dp = Array.from({ length: x.length + 1 }, () => new Int32Array(y.length + 1));
  for (let p = x.length - 1; p >= 0; p--) for (let q = y.length - 1; q >= 0; q--) dp[p][q] = x[p] === y[q] ? dp[p + 1][q + 1] + 1 : Math.max(dp[p + 1][q], dp[p][q + 1]);
  const out = [];
  let p = 0;
  let q = 0;
  while (p < x.length || q < y.length) {
    if (p < x.length && q < y.length && x[p] === y[q]) {
      p++;
      q++;
    } else if (q < y.length && (p >= x.length || dp[p][q + 1] >= dp[p + 1][q])) {
      out.push(`+ ${head + q + 1}: ${y[q]}`);
      q++;
    } else {
      out.push(`- ${head + p + 1}: ${x[p]}`);
      p++;
    }
  }
  return out;
}

function checkWithCli(bin, config, root, file, fix) {
  const before = readFileSync(file, "utf8");
  const rel = relative(root, file).split(sep).join("/");
  const args = [bin, ...config.args, "--no-globs", ...(fix ? ["--fix"] : []), `:${rel}`];
  const r = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.error) return { status: 2, output: [r.error.message] };
  const output = [r.stdout, r.stderr].map((s) => (s ?? "").trimEnd()).filter(Boolean);
  if (fix) {
    const after = readFileSync(file, "utf8");
    if (after !== before) output.push("変わった行（インラインコードの中身と、番号付きの箇条書きの番号が変わっていれば、元に戻す）：", ...changedLines(before, after));
  }
  const status = r.status === 0 || r.status === 1 ? r.status : 2;
  if (status === 2) output.push(r.status === null ? `${CLI} がシグナル ${r.signal} で終了した` : `${CLI} が終了コード ${r.status} で終わった`);
  return { status, output };
}

// ---- 本体 ----

function checkFile(file, fix, roots) {
  const dir = dirname(file);
  if (!roots.has(dir)) roots.set(dir, repoRoot(dir));
  const root = roots.get(dir);
  const config = root ? repoConfig(root) : null;
  const bin = config ? repoCli(root) : null;
  if (bin) {
    const { status, output } = checkWithCli(bin, config, root, file, fix);
    return { status, header: `リポジトリの ${CLI}（設定：${config.name}）`, output };
  }
  const text = readFileSync(file, "utf8");
  const result = checkBundled(text, fix);
  if (fix && result.text !== text) writeFileSync(file, result.text);
  const output = [];
  if (config) output.push(`リポジトリに ${CLI} の設定（${config.name}）があるが、直下の node_modules に ${CLI} が無いので、リポジトリの規則では検査していない。依存パッケージを入れれば、リポジトリの規則で検査できる`);
  const fixedRules = Object.entries(result.fixed).sort(([x], [y]) => x.localeCompare(y));
  if (fixedRules.length > 0) output.push(`直した：${fixedRules.map(([rule, count]) => `${rule} ${count}件`).join("、")}`);
  if (result.remaining.length > 0) output.push("残った指摘：", ...result.remaining.map((x) => `  ${describe(x)}`));
  else output.push("指摘なし");
  return { status: result.remaining.length > 0 ? 1 : 0, header: "同梱の規則", output };
}

function main(argv) {
  let opts;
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
  const roots = new Map();
  let status = 0;
  for (const name of opts.files) {
    let file;
    try {
      // リポジトリの直下と比べるので、実際のパスにそろえる。利用者に示す名前は、渡されたままにする。
      file = realpathSync.native(resolve(name));
      if (!statSync(file).isFile()) throw new Error("ファイルではない");
    } catch (e) {
      console.log(`== ${name}\nファイルを読めない：${e.code ?? e.message}\n`);
      status = 2;
      continue;
    }
    let r;
    try {
      r = checkFile(file, opts.fix, roots);
    } catch (e) {
      r = { status: 2, header: "失敗", output: [e.message] };
    }
    console.log(`== ${name}（${r.header}）`);
    if (r.output.length > 0) console.log(r.output.join("\n"));
    console.log("");
    status = Math.max(status, r.status);
  }
  return status;
}

process.exitCode = main(process.argv.slice(2));
