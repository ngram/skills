#!/usr/bin/env node
// 公開済みのパッケージの全版（か指定した版）を、レジストリの公開の HTTPS の API から取得し、パッケージのコードを実行せずに展開する。
// 展開したディレクトリは、scan.mjs --dir で検査する。依存パッケージは無く、Node.js 18 以降の標準機能だけで動く。
//
// 使い方:
//   node fetch_packages.mjs --registry <rubygems|npm|pypi|crates> --name <名前> --out <空のディレクトリ> [--version <版>]... [--max-bytes <数>]
//
//   --version    取得する版。繰り返し指定できる。付けなければ、レジストリの一覧にあるすべての版を取得する
//   --out        無いか空のディレクトリ。前の結果と混ざらないよう、中身があれば止める
//   --max-bytes  1つの配布物の取得と展開の大きさの上限（既定 500000000）
//
// 展開先は <out>/<版>/<配布物のファイル名>/ で、レジストリのメタデータ（作成者、メールアドレスなど）を <out>/<版>/registry-metadata.json に書く。
// 展開では、通常のファイルとディレクトリだけを書く。..、絶対パス、ドライブ名、: を含む要素、Windows の予約名、
// シンボリックリンク、ハードリンクなどの項目は書かず、書かなかった項目として出力に示す。
//
// 要求には、User-Agent としてスクリプトの名前だけを送る。利用者の情報は送らない。
// 環境変数 FETCH_PACKAGES_BASE_URL があれば、すべての要求をその URL（テスト用のサーバー）に向ける。
//
// 終了コード: すべての版を取得して展開できたら0、一部の版で失敗したら1、使い方の誤りと版の一覧を取得できないときは2。

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { gunzipSync, inflateRawSync } from "node:zlib";

const USAGE = `使い方: node fetch_packages.mjs --registry <rubygems|npm|pypi|crates> --name <名前> --out <空のディレクトリ> [--version <版>]... [--max-bytes <数>]

  --registry   レジストリ（rubygems、npm、pypi、crates）
  --name       パッケージの名前
  --out        展開先の、無いか空のディレクトリ
  --version    取得する版。繰り返し指定できる。付けなければ、すべての版を取得する
  --max-bytes  1つの配布物の取得と展開の大きさの上限（既定 500000000）

終了コード: すべての版を展開できたら0、一部の版で失敗したら1、使い方の誤りと版の一覧を取得できないときは2`;

const USER_AGENT = "repo-privacy-audit-fetch-packages";
const API_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 300_000;
const RETRY_AFTER_MAX_S = 60;
const SHOWN_SKIPPED = 10;
const REGISTRIES = ["rubygems", "npm", "pypi", "crates"];

// ---------------------------------------------------------------------------
// 引数

function parseArgs(argv) {
  const opts = { registry: null, name: null, out: null, versions: [], maxBytes: 500_000_000 };
  const need = (i, name) => {
    if (i >= argv.length) throw new Error(`${name} の値が無い`);
    return argv[i];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--registry") opts.registry = need(++i, a);
    else if (a === "--name") opts.name = need(++i, a);
    else if (a === "--out") opts.out = need(++i, a);
    else if (a === "--version") opts.versions.push(need(++i, a));
    else if (a === "--max-bytes") {
      opts.maxBytes = Number(need(++i, a));
      if (!Number.isInteger(opts.maxBytes) || opts.maxBytes <= 0) throw new Error(`--max-bytes が正の整数ではない: ${argv[i]}`);
    } else if (a === "-h" || a === "--help") return null;
    else throw new Error(`知らないオプション: ${a}`);
  }
  if (!REGISTRIES.includes(opts.registry)) throw new Error(`--registry は ${REGISTRIES.join("、")} のどれか`);
  if (!opts.name) throw new Error("--name が無い");
  if (!opts.out) throw new Error("--out が無い");
  return opts;
}

// ---------------------------------------------------------------------------
// HTTPS

class HttpError extends Error {
  constructor(url, status, body) {
    super(`HTTP ${status}（${url}）`);
    this.status = status;
    this.body = body;
  }
}

const BASE = process.env.FETCH_PACKAGES_BASE_URL?.replace(/\/$/, "") || null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// レジストリが示した URL も、https のものだけを取得する（テスト用のサーバーに向けたときは、その URL だけを許す）。
function checkUrl(url) {
  if (BASE ? url.startsWith(`${BASE}/`) : url.startsWith("https://")) return url;
  throw new Error(`https でない URL は取得しない: ${url}`);
}

// 429 には、Retry-After の秒数（上限60秒）を待って1回だけ取り直す。
async function request(url, timeoutMs, limit = Infinity) {
  checkUrl(url);
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: { "User-Agent": USER_AGENT }, redirect: "follow", signal: AbortSignal.timeout(timeoutMs) });
    checkUrl(res.url || url);
    if (res.status === 429 && attempt === 0) {
      const wait = Math.min(Number(res.headers.get("retry-after")) || 1, RETRY_AFTER_MAX_S);
      await res.arrayBuffer().catch(() => null);
      await sleep(wait * 1000);
      continue;
    }
    if (!res.ok) throw new HttpError(url, res.status, (await res.text().catch(() => "")).slice(0, 500));
    const length = Number(res.headers.get("content-length"));
    if (length > limit) throw new Error(`配布物が上限（${limit} バイト）より大きい`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > limit) throw new Error(`配布物が上限（${limit} バイト）より大きい`);
    return buf;
  }
}

const getJson = async (url) => JSON.parse((await request(url, API_TIMEOUT_MS)).toString("utf8"));

// ---------------------------------------------------------------------------
// レジストリごとの版の一覧
//
// 版の一覧は { version, files: [{ url, filename, hash }], metadata } の列。hash は { algorithm, encoding, value } か null。
// incomplete は、レジストリの一覧が一部しか返っていないときの足りない版の数。

const hex256 = (value) => (typeof value === "string" && /^[0-9a-f]{64}$/i.test(value) ? { algorithm: "sha256", encoding: "hex", value: value.toLowerCase() } : null);

async function listRubygems(name) {
  const base = BASE ?? "https://rubygems.org";
  const list = await getJson(`${base}/api/v1/versions/${encodeURIComponent(name)}.json`);
  if (!Array.isArray(list)) throw new Error("版の一覧の形が違う");
  const byVersion = new Map();
  for (const v of list) {
    if (typeof v?.number !== "string") continue;
    // プラットフォーム付きの版は、ファイル名の後ろにプラットフォームが付く（nokogiri-1.19.7-x86_64-linux-musl.gem）。
    const platform = typeof v.platform === "string" && v.platform !== "" && v.platform !== "ruby" ? `-${v.platform}` : "";
    const filename = `${name}-${v.number}${platform}.gem`;
    const entry = byVersion.get(v.number) ?? { version: v.number, files: [], metadata: { registry: "rubygems", name, version: v.number, platforms: [] } };
    entry.files.push({ url: `${base}/downloads/${encodeURIComponent(filename)}`, filename, hash: hex256(v.sha) });
    entry.metadata.platforms.push({ platform: v.platform ?? "ruby", authors: v.authors ?? null, created_at: v.created_at ?? null });
    byVersion.set(v.number, entry);
  }
  return { versions: [...byVersion.values()], incomplete: 0 };
}

// npm の integrity（sha512-<base64> など）か、古い版の shasum（SHA-1 の16進数）。
function npmHash(dist) {
  for (const part of String(dist?.integrity ?? "").split(/\s+/)) {
    const m = part.match(/^(sha512|sha384|sha256)-([A-Za-z0-9+/=]+)$/);
    if (m) return { algorithm: m[1], encoding: "base64", value: m[2] };
  }
  return typeof dist?.shasum === "string" && /^[0-9a-f]{40}$/i.test(dist.shasum) ? { algorithm: "sha1", encoding: "hex", value: dist.shasum.toLowerCase() } : null;
}

async function listNpm(name) {
  const base = BASE ?? "https://registry.npmjs.org";
  // スコープ付きの名前（@scope/name）は、/ を %2f にする。
  const doc = await getJson(`${base}/${name.startsWith("@") ? `@${encodeURIComponent(name.slice(1))}` : encodeURIComponent(name)}`);
  const versions = Object.entries(doc?.versions ?? {}).map(([version, v]) => {
    const url = v?.dist?.tarball;
    const filename = typeof url === "string" ? decodeURIComponent(url.split("/").pop()) : `${version}.tgz`;
    return {
      version,
      files: typeof url === "string" ? [{ url, filename, hash: npmHash(v.dist) }] : [],
      metadata: { registry: "npm", name, version, author: v?.author ?? null, maintainers: v?.maintainers ?? null, contributors: v?.contributors ?? null, _npmUser: v?._npmUser ?? null },
    };
  });
  return { versions, incomplete: 0 };
}

async function listPypi(name) {
  const base = BASE ?? "https://pypi.org";
  const doc = await getJson(`${base}/pypi/${encodeURIComponent(name)}/json`);
  const versions = Object.entries(doc?.releases ?? {}).map(([version, files]) => ({
    version,
    files: (Array.isArray(files) ? files : [])
      .filter((f) => typeof f?.url === "string" && typeof f?.filename === "string")
      .map((f) => ({ url: f.url, filename: f.filename, hash: hex256(f.digests?.sha256), yanked: f.yanked === true })),
    // 作成者は、版ごとに値が違いうるので、版を取得するときに /pypi/<名前>/<版>/json から読む。
    metadata: null,
  }));
  return { versions, incomplete: 0 };
}

async function pypiMetadata(name, version) {
  const base = BASE ?? "https://pypi.org";
  const info = (await getJson(`${base}/pypi/${encodeURIComponent(name)}/${encodeURIComponent(version)}/json`))?.info ?? {};
  const pick = ["author", "author_email", "maintainer", "maintainer_email", "home_page", "project_urls"];
  return { registry: "pypi", name, version, ...Object.fromEntries(pick.map((k) => [k, info[k] ?? null])) };
}

async function listCrates(name) {
  // API はパッケージごとに1回だけ呼ぶ（crates.io の方針は、1秒に1回まで）。配布物は、回数の制限の無い static.crates.io から取る。
  const api = BASE ?? "https://crates.io";
  const files = BASE ?? "https://static.crates.io";
  const doc = await getJson(`${api}/api/v1/crates/${encodeURIComponent(name)}`);
  const list = Array.isArray(doc?.versions) ? doc.versions : [];
  const versions = list.filter((v) => typeof v?.num === "string").map((v) => {
    const filename = `${name}-${v.num}.crate`;
    const by = v.published_by && typeof v.published_by === "object" ? { login: v.published_by.login ?? null, name: v.published_by.name ?? null } : null;
    return {
      version: v.num,
      files: [{ url: `${files}/crates/${encodeURIComponent(name)}/${encodeURIComponent(filename)}`, filename, hash: hex256(v.checksum) }],
      metadata: { registry: "crates", name, version: v.num, yanked: v.yanked === true, published_by: by },
    };
  });
  const total = Number(doc?.crate?.num_versions);
  return { versions, incomplete: Number.isInteger(total) && total > versions.length ? total - versions.length : 0 };
}

const LISTERS = { rubygems: listRubygems, npm: listNpm, pypi: listPypi, crates: listCrates };

// ---------------------------------------------------------------------------
// 展開先のパスの検査

const RESERVED = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\..*)?$/i;

// アーカイブの中の名前を、安全なパスの要素の列にする。書いてはいけない名前なら、理由の文字列を返す。
function safeParts(name) {
  if (/[\x00-\x1f\x7f]/.test(name)) return "制御文字を含む";
  if (name.startsWith("/") || name.startsWith("\\")) return "絶対パス";
  if (/^[A-Za-z]:/.test(name)) return "ドライブ名";
  const parts = name.split("/").filter((p) => p !== "" && p !== ".");
  if (parts.length === 0) return "空の名前";
  for (const p of parts) {
    if (p === "..") return "..";
    if (p.includes("\\")) return "\\ を含む";
    if (p.includes(":")) return ": を含む";
    if (RESERVED.test(p)) return "Windows の予約名";
    if (/[. ]$/.test(p)) return "末尾が . か空白";
  }
  return parts;
}

// 展開の書き込み先。書いた大きさの合計の上限と、大文字と小文字だけが違う同じパスを見る。
class Extractor {
  constructor(dest, maxBytes) {
    this.dest = resolve(dest);
    this.maxBytes = maxBytes;
    this.written = 0;
    this.files = 0;
    this.seen = new Set();
    this.skipped = [];
    mkdirSync(this.dest, { recursive: true });
  }

  skip(name, reason) {
    this.skipped.push({ name, reason });
  }

  target(name) {
    const parts = safeParts(name);
    if (typeof parts === "string") return this.skip(name, parts);
    const path = resolve(this.dest, ...parts);
    if (!path.startsWith(this.dest + sep)) return this.skip(name, "展開先の外");
    const key = parts.join("/").toLowerCase();
    if (this.seen.has(key)) return this.skip(name, "大文字と小文字だけが違う同じパス");
    this.seen.add(key);
    return { parts, path };
  }

  dir(name) {
    const t = this.target(name);
    if (!t) return;
    try {
      mkdirSync(t.path, { recursive: true });
    } catch (e) {
      this.skip(name, `書けない（${e.code ?? e.message}）`);
    }
  }

  file(name, data) {
    const t = this.target(name);
    if (!t) return;
    this.written += data.length;
    if (this.written > this.maxBytes) throw new Error(`展開した大きさが上限（${this.maxBytes} バイト）を超えた`);
    try {
      mkdirSync(join(t.path, ".."), { recursive: true });
      // wx：既にあるファイル（同じ名前の2つ目の項目）を上書きしない。
      writeFileSync(t.path, data, { flag: "wx" });
      this.files += 1;
    } catch (e) {
      this.skip(name, `書けない（${e.code ?? e.message}）`);
    }
  }
}

// ---------------------------------------------------------------------------
// gzip、tar、zip

function gunzip(buf, maxBytes) {
  try {
    return gunzipSync(buf, { maxOutputLength: maxBytes });
  } catch (e) {
    if (e.code === "ERR_BUFFER_TOO_LARGE" || e instanceof RangeError) throw new Error(`展開した大きさが上限（${maxBytes} バイト）を超えた`);
    throw new Error(`gzip を解けない（${e.message}）`);
  }
}

const cString = (buf) => {
  const end = buf.indexOf(0);
  return buf.toString("utf8", 0, end === -1 ? buf.length : end);
};

function tarNumber(field) {
  // 大きい値は、先頭のビットを立てた base-256 で書かれる。
  if (field[0] & 0x80) {
    let n = 0;
    for (let i = 1; i < field.length; i++) n = n * 256 + field[i];
    return n;
  }
  const s = cString(field).trim();
  return s === "" ? 0 : Number.parseInt(s, 8);
}

// pax の拡張ヘッダ（"<長さ> <キー>=<値>\n" の並び）。
function paxRecords(data) {
  const out = {};
  let pos = 0;
  while (pos < data.length) {
    const space = data.indexOf(0x20, pos);
    if (space === -1) break;
    const len = Number(data.toString("utf8", pos, space));
    if (!Number.isInteger(len) || len <= 0) break;
    const record = data.toString("utf8", space + 1, pos + len - 1);
    const eq = record.indexOf("=");
    if (eq !== -1) out[record.slice(0, eq)] = record.slice(eq + 1);
    pos += len;
  }
  return out;
}

// tar の項目を順に返す。{ name, type: "file" | "dir" | "other", typeflag, data }。
function* tarEntries(buf) {
  let pos = 0;
  let longName = null;
  let pax = {};
  while (pos + 512 <= buf.length) {
    const header = buf.subarray(pos, pos + 512);
    if (header.every((b) => b === 0)) return;
    const stored = tarNumber(header.subarray(148, 156));
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : header[i];
    if (sum !== stored) throw new Error("tar のヘッダが壊れている");
    const size = tarNumber(header.subarray(124, 136));
    const typeflag = String.fromCharCode(header[156] || 0x30);
    const data = buf.subarray(pos + 512, pos + 512 + size);
    if (data.length < size) throw new Error("tar が途中で切れている");
    pos += 512 + Math.ceil(size / 512) * 512;
    if (typeflag === "L") {
      longName = cString(data);
      continue;
    }
    if (typeflag === "x") {
      pax = paxRecords(data);
      continue;
    }
    if (typeflag === "g" || typeflag === "K") continue;
    let name = cString(header.subarray(0, 100));
    if (header.toString("latin1", 257, 262) === "ustar") {
      const prefix = cString(header.subarray(345, 500));
      if (prefix) name = `${prefix}/${name}`;
    }
    if (longName !== null) name = longName;
    if (pax.path !== undefined) name = pax.path;
    longName = null;
    pax = {};
    const type = typeflag === "0" || typeflag === "7" ? "file" : typeflag === "5" ? "dir" : "other";
    yield { name, type, typeflag, data };
  }
}

const TAR_TYPES = { 1: "ハードリンク", 2: "シンボリックリンク", 3: "文字デバイス", 4: "ブロックデバイス", 6: "FIFO" };

function extractTar(buf, ex) {
  for (const e of tarEntries(buf)) {
    if (e.type === "dir") ex.dir(e.name);
    else if (e.type === "file") ex.file(e.name, e.data);
    else ex.skip(e.name, TAR_TYPES[e.typeflag] ?? `種類 ${e.typeflag}`);
  }
}

function extractZip(buf, ex) {
  // 末尾の中央ディレクトリの終わり（EOCD）を探す。後ろにコメントが付くことがある。
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error("zip の終わりが見つからない");
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  let pos = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || pos === 0xffffffff) throw new Error("対応しない形式（ZIP64）");
  for (let n = 0; n < count; n++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) throw new Error("zip の中央ディレクトリが壊れている");
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const size = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const unixMode = buf.readUInt32LE(pos + 38) >>> 16;
    const local = buf.readUInt32LE(pos + 42);
    const name = buf.toString(flags & 0x800 ? "utf8" : "latin1", pos + 46, pos + 46 + nameLen);
    pos += 46 + nameLen + extraLen + commentLen;
    const kind = unixMode & 0xf000;
    if (kind === 0xa000) {
      ex.skip(name, "シンボリックリンク");
      continue;
    }
    if (name.endsWith("/")) {
      ex.dir(name);
      continue;
    }
    if (kind !== 0 && kind !== 0x8000) {
      ex.skip(name, "通常のファイルでない");
      continue;
    }
    if (flags & 0x1) {
      ex.skip(name, "暗号化した項目");
      continue;
    }
    if (compSize === 0xffffffff || size === 0xffffffff) {
      ex.skip(name, "ZIP64 の項目");
      continue;
    }
    if (method !== 0 && method !== 8) {
      ex.skip(name, `対応しない圧縮方式（${method}）`);
      continue;
    }
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw new Error("zip の項目のヘッダが壊れている");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + compSize);
    if (size > ex.maxBytes - ex.written) throw new Error(`展開した大きさが上限（${ex.maxBytes} バイト）を超えた`);
    let data;
    try {
      data = method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: Math.max(size, 1) });
    } catch (e) {
      throw new Error(`zip の項目を解けない（${name}、${e.message}）`);
    }
    if (data.length !== size) throw new Error(`zip の項目の大きさが合わない（${name}）`);
    ex.file(name, data);
  }
}

// RubyGems の .gem は、圧縮していない tar の中に、data.tar.gz、metadata.gz、checksums.yaml.gz が入っている。
function extractGem(buf, ex) {
  let data = false;
  for (const e of tarEntries(buf)) {
    if (e.type !== "file") continue;
    if (e.name === "data.tar.gz") {
      extractTar(gunzip(e.data, ex.maxBytes), new SubExtractor(ex, "data"));
      data = true;
    } else if (e.name === "metadata.gz") ex.file("metadata.yaml", gunzip(e.data, ex.maxBytes));
    else if (e.name === "checksums.yaml.gz") ex.file("checksums.yaml", gunzip(e.data, ex.maxBytes));
  }
  if (!data) throw new Error("gem の中に data.tar.gz が無い");
}

// 親の展開先の下のディレクトリに書く。大きさの合計と、書かなかった項目は親に数える。
class SubExtractor {
  constructor(parent, prefix) {
    this.parent = parent;
    this.prefix = prefix;
    this.maxBytes = parent.maxBytes;
  }

  get written() {
    return this.parent.written;
  }

  skip(name, reason) {
    this.parent.skip(`${this.prefix}/${name}`, reason);
  }

  // 中の名前を先に検査してから、prefix を付ける。prefix を付けたあとでは、先頭の / や C: が見えなくなるため。
  wrap(name, fn) {
    const parts = safeParts(name);
    if (typeof parts === "string") return this.skip(name, parts);
    fn(`${this.prefix}/${parts.join("/")}`);
  }

  dir(name) {
    this.wrap(name, (n) => this.parent.dir(n));
  }

  file(name, data) {
    this.wrap(name, (n) => this.parent.file(n, data));
  }
}

function formatOf(filename) {
  if (/\.(?:tgz|tar\.gz|crate)$/i.test(filename)) return "tgz";
  if (/\.(?:whl|zip)$/i.test(filename)) return "zip";
  if (/\.gem$/i.test(filename)) return "gem";
  return null;
}

function extract(format, buf, ex) {
  if (format === "tgz") extractTar(gunzip(buf, ex.maxBytes), ex);
  else if (format === "zip") extractZip(buf, ex);
  else extractGem(buf, ex);
}

// ---------------------------------------------------------------------------
// 版ごとの処理

function verify(buf, hash) {
  if (!hash) return true;
  return createHash(hash.algorithm).update(buf).digest(hash.encoding) === hash.value;
}

const showName = (s) => (/[\x00-\x1f\x7f]/.test(s) ? JSON.stringify(s) : s);

async function fetchVersion(opts, v) {
  const where = safeParts(v.version);
  if (typeof where === "string" || where.length !== 1) return { ok: false, line: `失敗（版の名前をディレクトリにできない: ${where}）` };
  if (v.files.length === 0) return { ok: false, line: "失敗（配布物が無い）" };
  const versionDir = join(opts.out, where[0]);
  mkdirSync(versionDir, { recursive: true });
  let metadata = v.metadata;
  const notes = [];
  if (opts.registry === "pypi") {
    try {
      metadata = await pypiMetadata(opts.name, v.version);
    } catch (e) {
      metadata = { registry: "pypi", name: opts.name, version: v.version, error: e.message };
      notes.push("メタデータを読めない");
    }
  }
  writeFileSync(join(versionDir, "registry-metadata.json"), `${JSON.stringify(metadata, null, 2)}\n`);

  const results = [];
  let extracted = 0;
  for (const f of v.files) {
    const label = showName(f.filename);
    const format = formatOf(f.filename);
    const part = safeParts(f.filename);
    if (!format) {
      results.push(`${label}: 対応しない形式`);
      continue;
    }
    if (typeof part === "string" || part.length !== 1) {
      results.push(`${label}: 失敗（ファイル名をディレクトリにできない: ${part}）`);
      continue;
    }
    try {
      const buf = await request(f.url, DOWNLOAD_TIMEOUT_MS, opts.maxBytes);
      if (!verify(buf, f.hash)) {
        results.push(`${label}: 失敗（ハッシュ値が一致しない）`);
        continue;
      }
      const ex = new Extractor(join(versionDir, part[0]), opts.maxBytes);
      extract(format, buf, ex);
      extracted += 1;
      const details = [`ファイル ${ex.files}`];
      if (!f.hash) details.push("ハッシュ値が無いので確かめていない");
      if (f.yanked) details.push("取り下げた配布物");
      if (ex.skipped.length) {
        const shown = ex.skipped.slice(0, SHOWN_SKIPPED).map((s) => `${showName(s.name)}（${s.reason}）`).join(", ");
        details.push(`書かなかった項目 ${ex.skipped.length}: ${shown}${ex.skipped.length > SHOWN_SKIPPED ? ` ほか ${ex.skipped.length - SHOWN_SKIPPED}` : ""}`);
      }
      results.push(`${label}: 展開した（${details.join("、")}）`);
    } catch (e) {
      results.push(`${label}: 失敗（${e instanceof HttpError ? `HTTP ${e.status}` : e.message}）`);
    }
  }
  const ok = extracted > 0 && results.every((r) => !r.includes(": 失敗"));
  if (v.metadata?.yanked) notes.push("取り下げた版");
  return { ok, line: `${ok ? "展開した" : "失敗"}${notes.length ? `（${notes.join("、")}）` : ""}`, results };
}

// ---------------------------------------------------------------------------

async function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error(`${e.message}\n${USAGE}`);
    return 2;
  }
  if (!opts) {
    console.log(USAGE);
    return 0;
  }
  opts.out = resolve(opts.out);
  if (existsSync(opts.out) && readdirSync(opts.out).length > 0) {
    console.error(`--out のディレクトリが空でない: ${opts.out}\n前の結果と混ざらないよう、新しいディレクトリを指定する`);
    return 2;
  }

  let listed;
  try {
    listed = await LISTERS[opts.registry](opts.name);
  } catch (e) {
    console.error(`版の一覧を取得できない: ${e instanceof HttpError ? `${e.message}${e.body ? `\n${e.body}` : ""}` : e.message}`);
    if (e instanceof HttpError && e.status === 403 && opts.registry === "crates") console.error("crates.io が要求を断った（User-Agent が受け付けられなかった可能性がある）");
    console.error("レジストリのコマンド（npm pack など）が使えれば、それで取得する。使えなければ、報告の「調べられなかった範囲」に書く");
    return 2;
  }
  if (listed.versions.length === 0) {
    console.error(`版が一つも無い: ${opts.registry} ${opts.name}（取り消された版は、レジストリの一覧に出ない）`);
    return 2;
  }

  const wanted = opts.versions.length ? opts.versions : listed.versions.map((v) => v.version);
  const byVersion = new Map(listed.versions.map((v) => [v.version, v]));
  mkdirSync(opts.out, { recursive: true });
  const lines = [];
  let ok = 0;
  for (const [i, version] of wanted.entries()) {
    process.stderr.write(`${i + 1}/${wanted.length}: ${version}\n`);
    const v = byVersion.get(version);
    if (!v) {
      lines.push(`${showName(version)}: 失敗（レジストリの一覧に無い）`);
      continue;
    }
    const r = await fetchVersion(opts, v);
    if (r.ok) ok += 1;
    lines.push(`${showName(version)}: ${r.line}`);
    for (const result of r.results ?? []) lines.push(`    ${result}`);
  }
  const failed = wanted.length - ok;
  console.log(`取得: ${opts.registry} ${opts.name} ${wanted.length} 版（成功 ${ok}、失敗 ${failed}）`);
  if (listed.incomplete) console.log(`レジストリの一覧が一部しか返っていない: 足りない版 ${listed.incomplete}（調べられなかった範囲に書く）`);
  console.log(lines.join("\n"));
  console.log(`次: node scan.mjs --dir ${opts.out}`);
  return failed > 0 || listed.incomplete ? 1 : 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (e) => {
    console.error(e.stack ?? String(e));
    process.exitCode = 2;
  },
);
