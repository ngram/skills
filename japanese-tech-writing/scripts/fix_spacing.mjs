#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ngram（ライセンスの本文は ../LICENSE-MIT.txt）
//
// Markdown の原稿の、日本語（全角文字）と半角の語の間の空白を検査し、--fix で除く。
// 依存パッケージは無く、Node.js 18 以降の標準機能だけで動く。
//
// 使い方: node fix_spacing.mjs [--fix] <ファイル>...
//
// 除く空白（--fix）:
//   - 全角文字と英数字の間（「Claude Code の設定」→「Claude Codeの設定」）。textlint の
//     ja-space-between-half-and-full-width（空白を入れない設定）に当たる
//   - 全角文字とインラインコードの間（「`git log` で」→「`git log`で」）。textlint の ja-space-around-code に当たる
// 直さずに場所を示すだけの箇所:
//   - 全角文字と、記号で始まる（または終わる）半角の語の間（「テンプレート .gitmessage」「./internal/... の」）。
//     空白を取ると読みにくくなることがあるので、取るか「テンプレート（.gitmessage）」のように括弧で示すかを人が決める。
//     git-commit スキルの check_message.mjs と同じ検査である
//   - URL の直後に全角の文字が続く箇所（「（https://example.com）」）。自動リンクがその文字まで含むので、<URL> か
//     [文字](URL) にする。どちらにするかは文書の書き方によるので、--fix では直さない
// 変えない箇所:
//   - ファイル先頭の frontmatter、コードブロック、インラインコードの中
//   - URL の前後（空白を除くと、URL の自動リンクの範囲が変わる）
//   - 行頭の引用、箇条書き、番号、見出しの記号の後ろと、見出しや箇条書きの後ろの節の番号（### 1. 、- 1. ）の後ろ
//   - 表の区切り（|）と強調の記号（* _ ~）の隣（空白を除くと、Markdown の解釈が変わることがある）
//   - HTML のコメント（<!-- から --> まで。複数行にまたがるものを含む）の中と、区切りの隣。コメントは表示されない注記や、
//     機械が読む印（sync-skills.mjs が生成するブロックのマーカーなど）なので、コードブロックと同じく検査しない。
//     インラインコードの中の <!-- は、コメントの始まりとして扱わない
//   - 自動生成のブロック（行頭の <!-- 名前:begin から <!-- 名前:end まで）。中身は生成元で決まるので、手で直さない。
//     終わりのマーカーが無ければ、ブロックを飛ばさずに検査し、注意を出す（注意は終了コードに含めない）
//
// 空白か URL の直後の全角の文字が残っていれば、その箇所を示して終了コード1で終わる。--fix のときは、除いた後に残った箇所を示す。
// 改行（LF か CRLF）と先頭の BOM は、読み込んだときのまま書き戻す。

import { readFileSync, writeFileSync } from "node:fs";

const USAGE = "使い方: node fix_spacing.mjs [--fix] <ファイル>...";
const BOM = 0xfeff;

// 行頭の書式の記号（引用、箇条書き、タスクリスト、番号付きの箇条書き、見出し）と、その後ろの節の番号（1.、1)、1.2、1.2.）。
// この後ろの空白は Markdown の書式か節の番号の区切りなので変えない。箇条書きの記号の繰り返し（- 1. ）と、見出しや箇条書きの
// 後ろの節の番号（### 1. ）も読み飛ばす。git-commit スキルの check_message.mjs の MARKER に合わせ、引用の記号と、
// 番号付きの箇条書きの 1) の形を足したもの。
// 区切りの記号の無い1つの数（### 1 状態）は、数と全角の文字の間の空白と見分けられないので、読み飛ばさない。
const MARKER = /^[ \t]*(?:>[ \t]?)*(?:(?:(?:(?:[-*+]|\d+[.)])[ \t]+)+(?:\[[ xX]\][ \t]+)?(?:#{1,6}[ \t]+)?|#{1,6}[ \t]+)(?:(?:\d+(?:\.\d+)*[.)]|\d+(?:\.\d+)+)[ \t]+)?|(?:\d+(?:\.\d+)*[.)]|\d+(?:\.\d+)+)[ \t]+)?/u;
// コードブロックの始まりと終わり。
const FENCE = /^[ \t]{0,3}(`{3,}|~{3,})/u;
// インラインコード（同じ数のバッククォートで囲んだ部分）。
const CODE_SPAN = /(`+)(?:[^`]|[^`][\s\S]*?[^`])\1(?!`)/gu;
const URL = /(?:https?|ftp):\/\/[^\s<>]+|www\.[^\s<>]+/gu;
const GAP = /[ \t]+/gu;
const ASCII = /^[!-~]$/u;
// 隣の空白を --fix で除く半角の文字。英数字と、インラインコードの端のバッククォート。
const FIXABLE = /^[A-Za-z0-9`]$/u;
// 隣の空白を変えない半角の記号。
const KEEP_NEXT_TO = new Set(["|", "*", "_", "~"]);
// HTML のコメントの区切り。
const COMMENT_OPEN = "<!--";
const COMMENT_CLOSE = "-->";
// 自動生成のブロックの始まりと終わりのマーカー。readme-writing スキルの readme_stats.mjs と同じ見分け方である。
const GENERATED_BEGIN = /^[ \t]*<!--\s*\S+:begin\b/u;
const GENERATED_END = /^[ \t]*<!--\s*\S+:end\b/u;
// URL の終わりを決める半角の記号（[文字](URL)、[URL](URL)、<URL> の終わり）。この後ろの全角の文字は、自動リンクに含まれない。
const URL_CLOSE = new Set([")", "]", ">"]);
const ASCII_RUN = /^[!-~]+/u;

// East Asian Width が W（全角）または F（Fullwidth）の範囲。git-commit スキルの check_message.mjs と同じ表である。
const WIDE_RANGES = [
  [0x1100, 0x115F], [0x231A, 0x231B], [0x2329, 0x232A], [0x23E9, 0x23EC], [0x23F0, 0x23F0],
  [0x23F3, 0x23F3], [0x25FD, 0x25FE], [0x2614, 0x2615], [0x2648, 0x2653], [0x267F, 0x267F],
  [0x2693, 0x2693], [0x26A1, 0x26A1], [0x26AA, 0x26AB], [0x26BD, 0x26BE], [0x26C4, 0x26C5],
  [0x26CE, 0x26CE], [0x26D4, 0x26D4], [0x26EA, 0x26EA], [0x26F2, 0x26F3], [0x26F5, 0x26F5],
  [0x26FA, 0x26FA], [0x26FD, 0x26FD], [0x2705, 0x2705], [0x270A, 0x270B], [0x2728, 0x2728],
  [0x274C, 0x274C], [0x274E, 0x274E], [0x2753, 0x2755], [0x2757, 0x2757], [0x2795, 0x2797],
  [0x27B0, 0x27B0], [0x27BF, 0x27BF], [0x2B1B, 0x2B1C], [0x2B50, 0x2B50], [0x2B55, 0x2B55],
  [0x2E80, 0x2E99], [0x2E9B, 0x2EF3], [0x2F00, 0x2FD5], [0x2FF0, 0x303E], [0x3041, 0x3096],
  [0x3099, 0x30FF], [0x3105, 0x312F], [0x3131, 0x318E], [0x3190, 0x31E3], [0x31EF, 0x321E],
  [0x3220, 0x3247], [0x3250, 0x4DBF], [0x4E00, 0xA48C], [0xA490, 0xA4C6], [0xA960, 0xA97C],
  [0xAC00, 0xD7A3], [0xF900, 0xFAFF], [0xFE10, 0xFE19], [0xFE30, 0xFE52], [0xFE54, 0xFE66],
  [0xFE68, 0xFE6B], [0xFF01, 0xFF60], [0xFFE0, 0xFFE6], [0x16FE0, 0x16FE4], [0x16FF0, 0x16FF1],
  [0x17000, 0x187F7], [0x18800, 0x18CD5], [0x18D00, 0x18D08], [0x1AFF0, 0x1AFF3], [0x1AFF5, 0x1AFFB],
  [0x1AFFD, 0x1AFFE], [0x1B000, 0x1B122], [0x1B132, 0x1B132], [0x1B150, 0x1B152], [0x1B155, 0x1B155],
  [0x1B164, 0x1B167], [0x1B170, 0x1B2FB], [0x1F004, 0x1F004], [0x1F0CF, 0x1F0CF], [0x1F18E, 0x1F18E],
  [0x1F191, 0x1F19A], [0x1F200, 0x1F202], [0x1F210, 0x1F23B], [0x1F240, 0x1F248], [0x1F250, 0x1F251],
  [0x1F260, 0x1F265], [0x1F300, 0x1F320], [0x1F32D, 0x1F335], [0x1F337, 0x1F37C], [0x1F37E, 0x1F393],
  [0x1F3A0, 0x1F3CA], [0x1F3CF, 0x1F3D3], [0x1F3E0, 0x1F3F0], [0x1F3F4, 0x1F3F4], [0x1F3F8, 0x1F43E],
  [0x1F440, 0x1F440], [0x1F442, 0x1F4FC], [0x1F4FF, 0x1F53D], [0x1F54B, 0x1F54E], [0x1F550, 0x1F567],
  [0x1F57A, 0x1F57A], [0x1F595, 0x1F596], [0x1F5A4, 0x1F5A4], [0x1F5FB, 0x1F64F], [0x1F680, 0x1F6C5],
  [0x1F6CC, 0x1F6CC], [0x1F6D0, 0x1F6D2], [0x1F6D5, 0x1F6D7], [0x1F6DC, 0x1F6DF], [0x1F6EB, 0x1F6EC],
  [0x1F6F4, 0x1F6FC], [0x1F7E0, 0x1F7EB], [0x1F7F0, 0x1F7F0], [0x1F90C, 0x1F93A], [0x1F93C, 0x1F945],
  [0x1F947, 0x1F9FF], [0x1FA70, 0x1FA7C], [0x1FA80, 0x1FA88], [0x1FA90, 0x1FABD], [0x1FABF, 0x1FAC5],
  [0x1FACE, 0x1FADB], [0x1FAE0, 0x1FAE8], [0x1FAF0, 0x1FAF8], [0x20000, 0x2FFFD], [0x30000, 0x3FFFD],
];

function isFull(ch) {
  const cp = ch.codePointAt(0);
  let lo = 0;
  let hi = WIDE_RANGES.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [start, end] = WIDE_RANGES[mid];
    if (cp < start) hi = mid - 1;
    else if (cp > end) lo = mid + 1;
    else return true;
  }
  return false;
}

// インラインコードの中身を、同じ長さの x に置き換える。位置を保ったまま、中身を検査の対象から外す。
function maskCode(line) {
  return line.replace(CODE_SPAN, (m, ticks) => ticks + "x".repeat(m.length - ticks.length * 2) + ticks);
}

// 日本語として扱う全角文字。全角の絵文字と記号（U+2300〜U+2BFF、U+1F000〜U+1FAFF）は、
// 日本語ではないので除く（「🤖 Generated」の空白は変えない）。
function isJapanese(ch) {
  const cp = ch.codePointAt(0);
  if ((cp >= 0x2300 && cp <= 0x2bff) || (cp >= 0x1f000 && cp <= 0x1faff)) return false;
  return isFull(ch);
}

// 位置 i の直前の1文字（サロゲートペアの文字も1文字として返す）。
function charBefore(s, i) {
  const cp = s.codePointAt(i - 1);
  if (i >= 2 && cp >= 0xdc00 && cp <= 0xdfff) return String.fromCodePoint(s.codePointAt(i - 2));
  return String.fromCodePoint(cp);
}

// 1行の中の HTML のコメントの範囲（区切りを含む、[始まり, 終わり) の列）を求める。inComment は、前の行から
// コメントが続いているか。インラインコードの中身を伏せた行で探すので、インラインコードの中の <!-- は数えない。
// 返す open は、この行の終わりでコメントが続いているか。
function commentRanges(line, inComment) {
  const masked = maskCode(line);
  const ranges = [];
  let pos = 0;
  let open = inComment;
  while (pos <= masked.length) {
    const start = open ? pos : masked.indexOf(COMMENT_OPEN, pos);
    if (start === -1) break;
    const close = masked.indexOf(COMMENT_CLOSE, open ? start : start + COMMENT_OPEN.length);
    if (close === -1) {
      ranges.push([start, masked.length]);
      return { ranges, open: true };
    }
    ranges.push([start, close + COMMENT_CLOSE.length]);
    pos = close + COMMENT_CLOSE.length;
    open = false;
  }
  return { ranges, open: false };
}

// 1行の中の、全角文字と半角の語の間の空白を探す。comments は、その行の HTML のコメントの範囲。
// 空白の左右の隣の文字のどちらかがコメントの中（区切りを含む）なら、その空白は検査しない。
function findGaps(line, comments = []) {
  const masked = maskCode(line);
  const start = masked.match(MARKER)[0].length;
  const urls = [...masked.matchAll(URL)].map((m) => [m.index, m.index + m[0].length]);
  const inUrl = (i) => urls.some(([s, e]) => s <= i && i < e);
  const inComment = (i) => comments.some(([s, e]) => s <= i && i < e);
  const gaps = [];
  for (const m of masked.slice(start).matchAll(GAP)) {
    const i = start + m.index;
    const j = i + m[0].length;
    if (i === 0 || j >= masked.length) continue; // 行頭の字下げと行末の空白
    if (inComment(i - 1) || inComment(j)) continue; // コメントの中と、区切りの隣
    const left = charBefore(masked, i);
    const right = String.fromCodePoint(masked.codePointAt(j));
    let half;
    let at;
    if (isJapanese(left) && ASCII.test(right)) {
      half = right;
      at = j;
    } else if (ASCII.test(left) && isJapanese(right)) {
      half = left;
      at = i - 1;
    } else {
      continue;
    }
    if (KEEP_NEXT_TO.has(half) || inUrl(at)) continue;
    gaps.push({ start: i, end: j, fixable: FIXABLE.test(half) });
  }
  return gaps;
}

// URL の直後に全角の文字が続く箇所を探す。自動リンクは URL の終わりを空白か < で決めるので、その全角の文字までリンクに含む。
// URL の始まりから続く半角の文字の並びの最後が ) ] > なら、リンクの終わりが決まっているので指摘しない。
function findUrlTails(line, comments = []) {
  const masked = maskCode(line);
  const inComment = (i) => comments.some(([s, e]) => s <= i && i < e);
  const tails = [];
  for (const m of masked.matchAll(URL)) {
    if (inComment(m.index)) continue;
    const run = m[0].match(ASCII_RUN)[0];
    const end = m.index + run.length;
    if (end >= masked.length || URL_CLOSE.has(run.at(-1))) continue;
    const next = String.fromCodePoint(masked.codePointAt(end));
    if (!isFull(next)) continue;
    const head = [...line.slice(m.index, end)];
    const shown = (head.length > 30 ? "…" + head.slice(-29).join("") : head.join("")) + [...line.slice(end)].slice(0, 4).join("");
    tails.push({ context: shown });
  }
  return tails;
}

// 空白の前後の数文字を、報告用に切り出す。
function context(line, g) {
  const before = [...line.slice(0, g.start)].slice(-6).join("");
  const after = [...line.slice(g.end)].slice(0, 6).join("");
  return before + line.slice(g.start, g.end) + after;
}

function processText(text, fix) {
  const bom = text.charCodeAt(0) === BOM;
  const body = bom ? text.slice(1) : text;
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  const lines = body.split(/\r\n|\n/);
  const problems = [];
  // 終わりのマーカーの無い、自動生成のブロックの始まりの行の番号。
  const unclosed = [];
  let fixed = 0;
  let inFrontmatter = lines[0] === "---";
  let fence = null;
  // 前の行から HTML のコメントが続いているか。コメントの中の行は、コードブロックの始まりとしても扱わない。
  let inComment = false;
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n];
    if (inFrontmatter) {
      if (n > 0 && (line === "---" || line === "...")) inFrontmatter = false;
      continue;
    }
    const f = inComment ? null : line.match(FENCE);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
      continue;
    }
    if (f) {
      fence = f[1];
      continue;
    }
    if (!inComment && GENERATED_BEGIN.test(line)) {
      // 自動生成のブロックの中身は生成元で決まるので、終わりのマーカーの行まで検査も修正もしない。
      const end = lines.findIndex((l, k) => k > n && GENERATED_END.test(l));
      if (end !== -1) {
        inComment = commentRanges(lines[end], false).open;
        n = end;
        continue;
      }
      unclosed.push(n + 1);
    }
    const comments = commentRanges(line, inComment);
    inComment = comments.open;
    let out = line;
    const gaps = findGaps(line, comments.ranges);
    for (const g of [...gaps].reverse()) {
      if (fix && g.fixable) {
        out = out.slice(0, g.start) + out.slice(g.end);
        fixed += 1;
      }
    }
    for (const g of gaps) {
      if (!(fix && g.fixable)) problems.push({ line: n + 1, context: context(line, g), kind: g.fixable ? "fixable" : "symbol" });
    }
    for (const t of findUrlTails(line, comments.ranges)) problems.push({ line: n + 1, context: t.context, kind: "url" });
    lines[n] = out;
  }
  problems.sort((a, b) => a.line - b.line);
  return { text: (bom ? String.fromCharCode(BOM) : "") + lines.join(eol), fixed, problems, unclosed };
}

const NOTES = {
  fixable: "全角文字と英数字（またはインラインコード）の間に空白がある。--fix で除ける",
  symbol: "全角文字と、記号で始まる（または終わる）語の間に空白がある。空白を取るか、括弧で示す",
  url: "URLの直後に全角の文字がある。自動リンクがその文字まで含むので、<URL>か[文字](URL)にする",
};

function main(argv) {
  const fix = argv.includes("--fix");
  const files = argv.filter((a) => a !== "--fix");
  if (files.length === 0) {
    console.log(USAGE);
    return 2;
  }
  let remaining = 0;
  for (const file of files) {
    const original = readFileSync(file, "utf8");
    const result = processText(original, fix);
    if (fix && result.text !== original) {
      writeFileSync(file, result.text);
      console.log(`${file}: ${result.fixed} か所の空白を除いた`);
    }
    for (const line of result.unclosed) {
      console.log(`${file}:${line}: 注意: 自動生成のブロックの終わりが無い。ブロックを飛ばさずに検査した`);
    }
    for (const p of result.problems) {
      console.log(`${file}:${p.line}: 「${p.context}」 ${NOTES[p.kind]}`);
    }
    remaining += result.problems.length;
  }
  if (remaining) {
    console.log(`\n${remaining} か所が規則に合いません`);
    return 1;
  }
  console.log("\n全角文字と半角の語の間に空白はありません");
  return 0;
}

process.exitCode = main(process.argv.slice(2));
