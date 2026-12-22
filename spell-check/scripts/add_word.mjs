#!/usr/bin/env node
// 誤字でない語と、綴りを保つ名前を、リポジトリの typos の設定ファイル（ユーザー辞書）に登録する。依存パッケージは無く、Node.js 18 以降の標準機能だけで動く。
//
// 使い方:
//   node add_word.mjs --word <語> [--file <指摘のあったファイル>]...
//   node add_word.mjs --name <名前> [--file <指摘のあったファイル>]...
//
// --word: 誤字でない語（固有名詞、製品名、略語など）。小文字にして [default.extend-words] に「<語> = "<語>"」を足す。
// --name: 綴りを保つ既存の名前（メソッド、変数、設定のキー、拡張子を除いたファイル名）。正規表現の特殊文字をエスケープし、
//         [default] の extend-ignore-re に足す。名前の部分だけが通り、同じ綴りの誤字が文章に出てくれば指摘される。
//         extend-identifiers は使わない。typos は - と . で語を区切ってから照らし合わせるので、- や . を含む名前が通らないため。
// --file: 指摘のあったファイル。繰り返し指定できる。そのファイルから最寄りの設定と、リポジトリ直下の設定の両方に足す。
//         typos は、ファイルのパスを渡すと最寄りの設定だけを使い、リポジトリ直下から「typos .」で起動すると直下の設定だけを使うため。
//         指定しないか、リポジトリの外のファイルだけなら、直下の設定だけに足す。
//
// 設定ファイルは、同じディレクトリでは typos が優先する順（typos.toml、_typos.toml、.typos.toml、Cargo.toml、pyproject.toml）に選ぶ。
// typos の表の無い Cargo.toml と pyproject.toml は設定に数えない。リポジトリ直下に設定が無ければ _typos.toml を作る。
// 設定が既にあるディレクトリには、新しいファイルを作らない。作ると、typos が新しいファイルを優先し、既存の設定が効かなくなるため。
//
// TOML は全体を解析し直さず、表の見出しと extend-ignore-re の配列の範囲だけを探して行を差し込む。既存の行、コメント、
// 改行コード、BOM は変えない。書いたあと、書いた設定のディレクトリごとに「typos --dump-config -」で設定を読めること、
// 「typos -」で登録した語が通ることを確かめる。インライン表やドット付きのキーで書いた既存の辞書には正しく足せないが、
// その場合は typos の確認が失敗し、書く前の内容に戻す。
//
// --file のファイルは、check_spelling.mjs の files と同じく、設定と一緒に一時ディレクトリに写して typos で確かめ、
// 登録した語か名前についての指摘が残っていれば、書く前の内容に戻して失敗にする。渡した名前がファイルに書かれた形と違う
// （ファイルでは example\.com の箇所に example.com を渡した）と、「typos -」の確認は通るのに、ファイルの指摘は消えないため。
// 登録と関係の無い誤字では失敗にしない。--file が無ければファイルでは確かめられないので、そのことを出力で知らせる。
//
// 終了コード: 足したか、既に登録してあれば 0。typos の確認か、--file のファイルでの確認が失敗して元に戻したら 1。
// 使い方の誤り、リポジトリの外での実行、typos が無いとき、元に戻せなかったときは 2。

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

const USAGE = `使い方:
  node add_word.mjs --word <語> [--file <指摘のあったファイル>]...
  node add_word.mjs --name <名前> [--file <指摘のあったファイル>]...`;

// typos が読む設定ファイルの名前。typos.toml などは名前だけで、pyproject.toml と Cargo.toml は typos の表があるときだけ設定になる。
const CONFIG_NAMES = ["typos.toml", "_typos.toml", ".typos.toml", "pyproject.toml", "Cargo.toml"];
const TYPOS_TABLE = {
  "pyproject.toml": /^\s*\[tool\.typos[.\]]/mu,
  "Cargo.toml": /^\s*\[(?:package|workspace)\.metadata\.typos[.\]]/mu,
};
// 同じディレクトリに複数の設定があるときに、typos が使う順（typos-cli 1.51.1 で確かめた）。
const CONFIG_PRIORITY = ["typos.toml", "_typos.toml", ".typos.toml", "Cargo.toml", "pyproject.toml"];
// 正規表現の特殊文字。
const REGEX_SPECIAL = /[\\.^$|?*+()[\]{}]/gu;

class CheckError extends Error {}

// typos が起動できるか。入っていなければ false。
function typosAvailable() {
  const r = spawnSync("typos", ["--version"], { encoding: "utf8" });
  if (r.error?.code === "ENOENT") return false;
  if (r.error) throw new CheckError(`typos を起動できない: ${r.error.message}`);
  return true;
}

// typos.toml などの設定か。pyproject.toml と Cargo.toml は、typos の表があるときだけ設定とみなす。
function isTyposConfig(name, content) {
  if (!CONFIG_NAMES.includes(name)) return false;
  const table = TYPOS_TABLE[name];
  return table ? table.test(content) : true;
}

// 今いるリポジトリの直下。リポジトリの外なら null。
function repoTop() {
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (r.error || r.status !== 0) return null;
  return realpathSync.native(r.stdout.trim());
}

function parseArgs(argv) {
  const opts = { kind: null, value: null, files: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = argv[i + 1];
    if (!["--word", "--name", "--file"].includes(a) || v === undefined) return null;
    i++;
    if (a === "--file") opts.files.push(v);
    else if (opts.kind !== null) return null;
    else {
      opts.kind = a.slice(2);
      opts.value = v;
    }
  }
  if (opts.kind === null || opts.value === "") return null;
  return opts;
}

// ディレクトリ（リポジトリ直下からの相対パスの区切りは問わない）にある typos の設定ファイル。無ければ null。
function configIn(dir) {
  for (const name of CONFIG_PRIORITY) {
    const p = join(dir, name);
    if (existsSync(p) && statSync(p).isFile() && isTyposConfig(name, readFileSync(p, "utf8"))) return p;
  }
  return null;
}

// 足す先の設定ファイル。最寄りの設定と、リポジトリ直下の設定（無ければ作る _typos.toml）を、重複を除いて返す。
function targets(top, files) {
  const found = [];
  for (const arg of files) {
    let real;
    try {
      real = realpathSync.native(arg);
    } catch (e) {
      throw new CheckError(`ファイルを読めない（${arg}）: ${e.message}`);
    }
    const rel = relative(top, real);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) continue;
    for (let dir = dirname(real); ; dir = dirname(dir)) {
      const p = configIn(dir);
      if (p) {
        found.push(p);
        break;
      }
      if (dir === top || dirname(dir) === dir) break;
    }
  }
  found.push(configIn(top) ?? join(top, "_typos.toml"));
  return [...new Set(found)];
}

// 設定ファイルの表の名前の前に付ける語。
function tablePrefix(path, text) {
  const name = basename(path);
  if (name === "pyproject.toml") return "tool.typos.";
  if (name === "Cargo.toml") return /^\s*\[workspace\.metadata\.typos[.\]]/mu.test(text) ? "workspace.metadata.typos." : "package.metadata.typos.";
  return "";
}

// 表の見出しの名前を、空白と引用符を除いた形にそろえる（[ "default" . extend-words ] → default.extend-words）。
function normalizeKey(s) {
  return s.split(".").map((k) => k.trim().replace(/^"(.*)"$|^'(.*)'$/su, "$1$2")).join(".");
}

// TOML の文字列の中か、値の配列とインライン表の中かを追いながら、表の見出しと、キーの行の始まりを探す。
// 戻り値: headers（{ name, line }）と、各行が値の外（文字列や配列の続きでない）で始まるかの配列 top。
function structure(lines) {
  const headers = [];
  const top = [];
  let depth = 0;
  let str = null; // 複数行の文字列の閉じる記号（''' か """）
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n];
    top.push(depth === 0 && str === null);
    if (depth === 0 && str === null) {
      const m = line.match(/^\s*\[([^[\]]+)\]\s*(?:#.*)?$/u);
      if (m) {
        headers.push({ name: normalizeKey(m[1]), line: n });
        continue;
      }
    }
    let i = 0;
    while (i < line.length) {
      if (str !== null) {
        if (str === '"""' && line[i] === "\\") {
          i += 2;
          continue;
        }
        if (line.startsWith(str, i)) {
          i += 3;
          while (line[i] === str[0]) i++;
          str = null;
          continue;
        }
        i++;
        continue;
      }
      const c = line[i];
      if (c === "#") break;
      if (line.startsWith("'''", i) || line.startsWith('"""', i)) {
        str = line.slice(i, i + 3);
        i += 3;
        continue;
      }
      if (c === "'" || c === '"') {
        i = skipString(line, i);
        continue;
      }
      if (c === "[" || c === "{") depth++;
      else if (c === "]" || c === "}") depth = Math.max(0, depth - 1);
      i++;
    }
  }
  return { headers, top };
}

// 1行の文字列（'...' か "..."）の次の位置。
function skipString(line, i) {
  const q = line[i];
  for (let j = i + 1; j < line.length; j++) {
    if (q === '"' && line[j] === "\\") j++;
    else if (line[j] === q) return j + 1;
  }
  return line.length;
}

// 表の範囲（見出しの行と、次の見出しの行の位置）。無ければ null。同じ名前の表が複数あれば最初のもの（typos が誤りにする）。
function tableRange(info, lines, name) {
  const i = info.headers.findIndex((h) => h.name === name);
  if (i < 0) return null;
  return { header: info.headers[i].line, end: i + 1 < info.headers.length ? info.headers[i + 1].line : lines.length };
}

// 表の中の、値の外で始まる行のうち、キーが key の行の位置。
function keyLine(info, lines, range, key) {
  for (let n = range.header + 1; n < range.end; n++) {
    if (!info.top[n]) continue;
    const m = lines[n].match(/^\s*("(?:[^"\\]|\\.)*"|'[^']*'|[A-Za-z0-9_-]+)\s*=/u);
    if (m && normalizeKey(m[1]) === key) return n;
  }
  return -1;
}

// 表の最後のキーの行の次の位置。表の末尾の空行とコメントの行は、次の表の見出しに付くものとして飛ばす。
function insertAt(info, lines, range) {
  let n = range.end - 1;
  while (n > range.header && info.top[n] && /^\s*(?:#.*)?$/u.test(lines[n])) n--;
  return n + 1;
}

function indentOf(lines, info, range) {
  for (let n = range.header + 1; n < range.end; n++) {
    if (info.top[n] && !/^\s*(?:#.*)?$/u.test(lines[n])) return lines[n].match(/^\s*/u)[0];
  }
  return "";
}

// TOML の文字列の値を戻す。基本文字列のエスケープは、よく使うものだけを扱う。
function decodeString(s) {
  if (s.startsWith("'")) return s.slice(1, -1);
  return s.slice(1, -1).replace(/\\(u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)/gu, (_, e) => {
    if (e.length > 1) return String.fromCodePoint(Number.parseInt(e.slice(1), 16));
    return { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", '"': '"', "\\": "\\" }[e] ?? e;
  });
}

function tomlString(s) {
  if (!/['\r\n]/u.test(s)) return `'${s}'`;
  return `"${s.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"').replace(/\r/gu, "\\r").replace(/\n/gu, "\\n")}"`;
}

// 配列の範囲を、key の行の = の後ろから探す。文字列の中の ] は数えない。
// 戻り値: 開く [ と閉じる ] の位置（全体の文字列での位置）、要素の文字列、最後の要素か , の位置。
function arrayAt(text, start) {
  let i = text.indexOf("=", start) + 1;
  while (/[ \t]/u.test(text[i])) i++;
  if (text[i] !== "[") return null;
  const open = i;
  const items = [];
  let last = -1;
  let depth = 0;
  for (i = open + 1; i < text.length; i++) {
    const c = text[i];
    if (c === "#") {
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    if (c === "'" || c === '"') {
      const multi = text.startsWith(c.repeat(3), i);
      let j;
      if (multi) {
        j = text.indexOf(c.repeat(3), i + 3);
        j = j < 0 ? text.length : j + 3;
      } else {
        const nl = text.indexOf("\n", i);
        j = i + skipString(text.slice(i, nl < 0 ? text.length : nl), 0);
      }
      if (depth === 0 && !multi) items.push(decodeString(text.slice(i, j)));
      last = j - 1;
      i = j - 1;
      continue;
    }
    if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") {
      if (depth === 0) return { open, close: i, items, last };
      depth--;
    }
    if (!/\s/u.test(c)) last = i;
  }
  return null;
}

// 文字列 text の位置 pos を含む行の、先頭の空白。
function lineIndent(text, pos) {
  const s = text.lastIndexOf("\n", pos - 1) + 1;
  return text.slice(s).match(/^[ \t]*/u)[0];
}

// 設定の文字列（改行は LF）に、語か名前を足す。戻り値は { text, line, added }。line は出力に示す説明。
function addTo(text, prefix, kind, value) {
  const lines = text.split("\n");
  const info = structure(lines);
  if (kind === "word") {
    const table = `${prefix}default.extend-words`;
    const entry = `${value} = "${value}"`;
    const line = `[${table}] に ${entry}`;
    const range = tableRange(info, lines, table);
    if (range && keyLine(info, lines, range, value) >= 0) return { text, line, added: false };
    if (range) {
      const at = insertAt(info, lines, range);
      lines.splice(at, 0, `${indentOf(lines, info, range)}${entry}`);
      return { text: lines.join("\n"), line, added: true };
    }
    return { text: appendTable(lines, table, entry), line, added: true };
  }
  const table = `${prefix}default`;
  const re = value.replace(REGEX_SPECIAL, "\\$&");
  const elem = tomlString(re);
  const line = `[${table}] の extend-ignore-re に ${elem}`;
  const range = tableRange(info, lines, table);
  if (!range) return { text: appendTable(lines, table, `extend-ignore-re = [${elem}]`), line, added: true };
  const n = keyLine(info, lines, range, "extend-ignore-re");
  if (n < 0) {
    lines.splice(range.header + 1, 0, `${indentOf(lines, info, range)}extend-ignore-re = [${elem}]`);
    return { text: lines.join("\n"), line, added: true };
  }
  const start = lines.slice(0, n).reduce((sum, l) => sum + l.length + 1, 0);
  const arr = arrayAt(text, start);
  if (!arr) throw new CheckError(`extend-ignore-re の配列を読めない（${n + 1}行目）`);
  if (arr.items.includes(re)) return { text, line, added: false };
  let insert;
  let at;
  if (arr.last <= arr.open) {
    // 空の配列。
    at = arr.open + 1;
    insert = elem;
  } else if (!text.slice(arr.open, arr.close).includes("\n")) {
    at = arr.last + 1;
    insert = text[arr.last] === "," ? ` ${elem}` : `, ${elem}`;
  } else {
    const firstElem = text.slice(arr.open + 1).search(/\S/u) + arr.open + 1;
    const indent = text.slice(arr.open + 1, firstElem).includes("\n") ? lineIndent(text, firstElem) : lineIndent(text, start) + "  ";
    const sameLine = !text.slice(arr.last, arr.close).includes("\n");
    if (text[arr.last] === ",") {
      // 最後の要素の後ろに , がある。その行の末尾（コメントの後ろ）に、, を付けて足す。
      const eol = sameLine ? arr.close : text.indexOf("\n", arr.last);
      at = eol;
      insert = `\n${indent}${elem},`;
    } else if (sameLine) {
      at = arr.last + 1;
      insert = `,\n${indent}${elem}`;
    } else {
      // 最後の要素の後ろに , が無い。, を足し、その行の末尾に新しい要素の行を足す。
      const eol = text.indexOf("\n", arr.last);
      text = `${text.slice(0, arr.last + 1)},${text.slice(arr.last + 1)}`;
      at = eol + 1;
      insert = `\n${indent}${elem}`;
    }
  }
  return { text: `${text.slice(0, at)}${insert}${text.slice(at)}`, line, added: true };
}

// ファイルの末尾に、表の見出しと行を足す。
function appendTable(lines, table, entry) {
  const body = [...lines];
  while (body.length && body[body.length - 1] === "") body.pop();
  if (body.length) body.push("");
  body.push(`[${table}]`, entry, "");
  return body.join("\n");
}

// typos で、設定を読めることと、登録した語が通ることを確かめる。失敗したら、typos の出力を返す。
function verify(dir, input) {
  const dump = spawnSync("typos", ["--dump-config", "-", dir], { cwd: dir, encoding: "utf8" });
  if (dump.error) throw new CheckError(`typos を起動できない: ${dump.error.message}`);
  if (dump.status !== 0) return `typos --dump-config が終了コード ${dump.status} で失敗した（78 は設定ファイルの誤り）\n${(dump.stdout + dump.stderr).trim()}`;
  const r = spawnSync("typos", ["-"], { cwd: dir, encoding: "utf8", input });
  if (r.status !== 0) return `登録した語がまだ指摘される（typos の終了コード ${r.status}）\n${(r.stdout + r.stderr).trim()}`;
  return null;
}

// --file のファイルを、check_spelling.mjs の files と同じく、作業ツリーの設定と一緒に一時ディレクトリに写して typos で確かめる。
// リポジトリの外のファイルには、リポジトリ直下の設定を使う。
// 登録した語（--word）を含むか、それに含まれる語と、登録した名前（--name）に含まれる語の指摘を、「<ファイル>:<行>: <語>」の形で返す。
// --word で、指摘された語と違う語（lefthooks の箇所に lefthook）を渡したときも、指摘が残るため。
function remaining(top, files, kind, value) {
  const dir = mkdtempSync(join(tmpdir(), "add-word-check-"));
  try {
    const found = [];
    let outside = 0;
    for (const arg of new Set(files)) {
      const real = realpathSync.native(arg);
      const rel = relative(top, real);
      const inside = rel && !rel.startsWith("..") && !isAbsolute(rel);
      const root = join(dir, inside ? "repo" : `outside-${++outside}`);
      const path = inside ? rel.split(sep).join("/") : basename(real);
      const parts = inside ? path.split("/").slice(0, -1) : [];
      for (let i = parts.length; i >= 0; i--) {
        for (const name of CONFIG_NAMES) {
          const from = join(top, ...parts.slice(0, i), name);
          if (!existsSync(from) || !statSync(from).isFile()) continue;
          mkdirSync(join(root, ...parts.slice(0, i)), { recursive: true });
          writeFileSync(join(root, ...parts.slice(0, i), name), readFileSync(from));
        }
      }
      const file = join(root, ...path.split("/"));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, readFileSync(real));
      const r = spawnSync("typos", ["--format", "json", "--force-exclude", "--no-check-filenames", "--", path], { cwd: root, encoding: "utf8", maxBuffer: 1 << 30 });
      if (r.error) throw new CheckError(`typos を起動できない: ${r.error.message}`);
      if (r.status !== 0 && r.status !== 2) throw new CheckError(`typos が終了コード ${r.status} で失敗した（${arg}）\n${(r.stdout + r.stderr).trim()}`);
      for (const line of r.stdout.split(/\r?\n/u)) {
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.type !== "typo") continue;
        const typo = msg.typo.toLowerCase();
        if (kind === "word" ? typo.includes(value) || value.includes(typo) : value.toLowerCase().includes(typo)) found.push(`${arg}:${msg.line_num}: ${msg.typo}`);
      }
    }
    return found;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// 書く前の内容に戻す。戻せなかったファイルは、書く前の内容を一時ディレクトリに残してパスを返す。
function restore(saved) {
  const failed = [];
  for (const { path, before } of saved) {
    try {
      if (before === null) rmSync(path, { force: true });
      else writeFileSync(path, before);
    } catch (e) {
      const dir = mkdtempSync(join(tmpdir(), "add-word-backup-"));
      const copy = join(dir, basename(path));
      if (before !== null) writeFileSync(copy, before);
      failed.push(`${path}（${e.message}）: ${before === null ? "作ったファイルを消す" : `書く前の内容は ${copy}`}`);
    }
  }
  return failed;
}

function main(argv) {
  const opts = parseArgs(argv);
  if (!opts) {
    console.log(USAGE);
    return 2;
  }
  if (opts.kind === "word") {
    if (!/^[A-Za-z0-9]*[A-Za-z][A-Za-z0-9]*$/u.test(opts.value)) {
      console.log(`--word は英字と数字からなる語にする（${opts.value}）。それ以外の文字を含む名前は --name で登録する`);
      return 2;
    }
    opts.value = opts.value.toLowerCase();
  }
  let saved = [];
  try {
    if (!typosAvailable()) {
      console.log("typosが見つからないため、登録しなかった");
      return 2;
    }
    const top = repoTop();
    if (top === null) {
      console.log("リポジトリの外なので、登録する設定ファイルが無い");
      return 2;
    }
    const plans = targets(top, opts.files).map((path) => {
      const before = existsSync(path) ? readFileSync(path) : null;
      const raw = before === null ? "" : before.toString("utf8");
      const bom = raw.startsWith("\uFEFF");
      const body = bom ? raw.slice(1) : raw;
      const crlf = body.includes("\r\n");
      const lf = body.replace(/\r\n/gu, "\n");
      const r = addTo(lf, tablePrefix(path, lf), opts.kind, opts.value);
      const out = `${bom ? "\uFEFF" : ""}${crlf ? r.text.replace(/\n/gu, "\r\n") : r.text}`;
      return { path, before, out, ...r };
    });
    // すべての書き込みの前に、書く前の内容を覚えておく。途中で失敗しても、書いたファイルを戻せるようにするため。
    saved = plans.filter((p) => p.added).map(({ path, before }) => ({ path, before }));
    for (const p of plans.filter((x) => x.added)) writeFileSync(p.path, p.out);
    // 確かめられなかったときに、設定を戻して終了コード 1（戻せなければ 2）で終える。
    const fail = (message) => {
      const failed = restore(saved);
      saved = [];
      console.log(`登録しなかった: ${message}`);
      if (failed.length) {
        console.log(`戻せなかったファイル:\n${failed.join("\n")}`);
        return 2;
      }
      return 1;
    };
    for (const dir of new Set(plans.filter((p) => p.added).map((p) => dirname(p.path)))) {
      const err = verify(dir, `${opts.value}\n`);
      if (err) return fail(`typos の確認が失敗したので、設定ファイルを書く前の内容に戻した（${relative(top, dir) || "."}）\n${err}`);
    }
    const left = remaining(top, opts.files, opts.kind, opts.value);
    if (left.length) {
      const how = opts.kind === "name" ? "名前は、ファイルに書かれた形のまま（正規表現の中なら \\ も含めて）渡す" : "語は、指摘された語のまま渡す";
      return fail(`登録しても --file のファイルに指摘が残るので、設定ファイルを書く前の内容に戻した。${how}\n残った指摘:\n${left.join("\n")}`);
    }
    saved = [];
    const label = opts.kind === "word" ? "誤字でない語" : "綴りを保つ名前";
    const added = plans.some((p) => p.added);
    console.log(`${added ? "登録した" : "登録済み"}: ${argv[argv.indexOf(`--${opts.kind}`) + 1]}（${label}）`);
    for (const p of plans) {
      const rel = relative(top, p.path).split(sep).join("/");
      console.log(`${rel}: ${p.line} ${p.added ? (p.before === null ? "を足した（ファイルを作った）" : "を足した") : "は既にある"}`);
    }
    if (!opts.files.length) console.log("--file が無いので、ファイルでは確かめていない。check_spelling.mjs をかけ直して、指摘が消えたことを確かめる");
    if (added) console.log("staged でかけ直すときは、足した設定ファイルを先にステージする");
    return 0;
  } catch (e) {
    const failed = saved.length ? restore(saved) : [];
    if (failed.length) console.log(`戻せなかったファイル:\n${failed.join("\n")}`);
    if (!(e instanceof CheckError)) throw e;
    console.log(e.message);
    return 2;
  }
}

process.exitCode = main(process.argv.slice(2));
