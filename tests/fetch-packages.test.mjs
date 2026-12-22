// repo-privacy-audit/scripts/fetch_packages.mjs の動作確認。node --test tests/*.test.mjs で実行する。
// 外部のネットワークには接続しない。このテストのプロセスが 127.0.0.1 で動かすサーバーが、4つのレジストリの応答と配布物を返し、
// 環境変数 FETCH_PACKAGES_BASE_URL で、スクリプトの要求をそのサーバーに向ける。配布物の tar と zip は、テストの中で組み立てる。

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync, gzipSync } from "node:zlib";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "repo-privacy-audit", "scripts", "fetch_packages.mjs");
const ROOT = mkdtempSync(join(tmpdir(), "fetch-packages-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));

// ---------------------------------------------------------------------------
// tar と zip の組み立て

function tarHeader({ name, size, type = "0", linkname = "", prefix = "" }) {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, "utf8");
  h.write("0000644\0", 100);
  h.write("0000000\0", 108);
  h.write("0000000\0", 116);
  h.write(`${size.toString(8).padStart(11, "0")}\0`, 124);
  h.write("00000000000\0", 136);
  h.write("        ", 148);
  h.write(type, 156);
  h.write(linkname, 157, 100);
  h.write("ustar\0", 257, "latin1");
  h.write("00", 263, "latin1");
  h.write(prefix, 345, 155);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");
  return h;
}

// entries: { name, data?, type?, linkname?, prefix? } の列。
function tar(entries) {
  const parts = [];
  for (const e of entries) {
    const data = Buffer.from(e.data ?? "");
    parts.push(tarHeader({ ...e, size: data.length }), data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

const paxRecord = (key, value) => {
  const body = ` ${key}=${value}\n`;
  let len = body.length + 1;
  while (String(len).length + Buffer.byteLength(body) !== len) len = String(len).length + Buffer.byteLength(body);
  return `${len}${body}`;
};

// entries: { name, data?, method? (0 か 8), mode? (unix のモード) } の列。
function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const raw = Buffer.from(e.data ?? "");
    const method = e.method ?? 8;
    const body = method === 8 ? deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((e.mode ?? 0o100644) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const sha512b64 = (buf) => createHash("sha512").update(buf).digest("base64");

// ---------------------------------------------------------------------------
// テスト用のレジストリ

// routes: パス → { status?, body (Buffer か文字列か JSON の値), headers? }。requests に、受けた要求を残す。
async function registry(routes) {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push({ url: req.url, userAgent: req.headers["user-agent"] });
    const route = routes[decodeURIComponent(req.url)] ?? routes[req.url];
    if (!route) {
      res.writeHead(404).end("not found");
      return;
    }
    const r = typeof route === "function" ? route(requests) : route;
    const body = Buffer.isBuffer(r.body) ? r.body : Buffer.from(typeof r.body === "string" ? r.body : JSON.stringify(r.body));
    res.writeHead(r.status ?? 200, r.headers ?? {}).end(body);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, requests, close: () => new Promise((r) => server.close(r)) };
}

// routes を、立てたサーバーの URL を受け取って組み立てる。
async function registryWith(build) {
  const routes = {};
  const s = await registry(routes);
  Object.assign(routes, build(s.base));
  return s;
}

let count = 0;
const newOut = () => join(ROOT, `out-${++count}`, "pkg");

function run(base, args) {
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { env: { ...process.env, FETCH_PACKAGES_BASE_URL: base } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (status) => resolveRun({ status, stdout, stderr }));
  });
}

const read = (...p) => readFileSync(join(...p), "utf8");

// ---------------------------------------------------------------------------

test("npm：全版を取得して展開し、作成者と公開した利用者を registry-metadata.json に書く。--version で絞れる", async () => {
  const v1 = gzipSync(tar([{ name: "package/package.json", data: '{"name":"demo"}' }, { name: "package/index.js", data: "x" }]));
  const v2 = gzipSync(tar([{ name: "package/index.js", data: "y" }]));
  const r1 = await registryWith((b) => ({
    "/@o%2Fdemo": { body: { versions: {
      "1.0.0": { dist: { tarball: `${b}/demo/-/demo-1.0.0.tgz`, integrity: `sha512-${sha512b64(v1)}` }, author: { name: "Taro" }, _npmUser: { name: "taro", email: "t@example.com" } },
      "2.0.0": { dist: { tarball: `${b}/demo/-/demo-2.0.0.tgz`, shasum: createHash("sha1").update(v2).digest("hex") } },
    } } },
    "/demo/-/demo-1.0.0.tgz": { body: v1 },
    "/demo/-/demo-2.0.0.tgz": { body: v2 },
  }));
  try {
    const out = newOut();
    const r = await run(r1.base, ["--registry", "npm", "--name", "@o/demo", "--out", out]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^取得: npm @o\/demo 2 版（成功 2、失敗 0）$/m);
    assert.equal(read(out, "1.0.0", "demo-1.0.0.tgz", "package", "index.js"), "x");
    assert.equal(read(out, "2.0.0", "demo-2.0.0.tgz", "package", "index.js"), "y");
    const meta = JSON.parse(read(out, "1.0.0", "registry-metadata.json"));
    assert.deepEqual([meta.author, meta._npmUser], [{ name: "Taro" }, { name: "taro", email: "t@example.com" }]);
    assert.match(r.stdout, new RegExp(`^次: node scan\\.mjs --dir ${out.replace(/[\\.]/g, "\\$&")}$`, "m"));
    assert.ok(r1.requests.every((q) => q.userAgent === "repo-privacy-audit-fetch-packages"), JSON.stringify(r1.requests));

    const only = newOut();
    const r2 = await run(r1.base, ["--registry", "npm", "--name", "@o/demo", "--out", only, "--version", "2.0.0"]);
    assert.equal(r2.status, 0, r2.stdout + r2.stderr);
    assert.deepEqual(readdirSync(only), ["2.0.0"]);
  } finally {
    await r1.close();
  }
});

test("RubyGems：.gem の data.tar.gz と metadata.gz を展開し、プラットフォーム付きの版のファイル名を組み立てる", async () => {
  const gem = (body) => tar([
    { name: "metadata.gz", data: gzipSync("--- !ruby/object:Gem::Specification\nname: demo\nemail: a@example.com\n") },
    { name: "data.tar.gz", data: gzipSync(tar([{ name: "lib/demo.rb", data: body }, { name: "../evil.rb", data: "e" }])) },
    { name: "checksums.yaml.gz", data: gzipSync("SHA256: {}\n") },
  ]);
  const ruby = gem("puts 1");
  const linux = gem("puts 2");
  const s = await registry({
    "/api/v1/versions/demo.json": { body: [
      { number: "0.2.0", platform: "ruby", sha: sha256(ruby), authors: "Taro" },
      { number: "0.2.0", platform: "x86_64-linux", sha: sha256(linux), authors: "Taro" },
    ] },
    "/downloads/demo-0.2.0.gem": { body: ruby },
    "/downloads/demo-0.2.0-x86_64-linux.gem": { body: linux },
  });
  try {
    const out = newOut();
    const r = await run(s.base, ["--registry", "rubygems", "--name", "demo", "--out", out]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(read(out, "0.2.0", "demo-0.2.0.gem", "data", "lib", "demo.rb"), "puts 1");
    assert.equal(read(out, "0.2.0", "demo-0.2.0-x86_64-linux.gem", "data", "lib", "demo.rb"), "puts 2");
    assert.match(read(out, "0.2.0", "demo-0.2.0.gem", "metadata.yaml"), /email: a@example\.com/);
    assert.ok(existsSync(join(out, "0.2.0", "demo-0.2.0.gem", "checksums.yaml")));
    assert.match(r.stdout, /書かなかった項目 1: data\/\.\.\/evil\.rb（\.\.）/);
    assert.equal(JSON.parse(read(out, "0.2.0", "registry-metadata.json")).platforms.length, 2);
  } finally {
    await s.close();
  }
});

test("PyPI：wheel と sdist を展開し、対応しない形式は飛ばす。作成者は版ごとの JSON から読む", async () => {
  const whl = zip([{ name: "demo/__init__.py", data: "a = 1\n" }, { name: "demo-1.0.dist-info/METADATA", data: "Name: demo\n", method: 0 }]);
  const sdist = gzipSync(tar([{ name: "demo-1.0/setup.py", data: "print(1)\n" }]));
  const srv = await registryWith((b) => ({
    "/pypi/demo/json": { body: { releases: { "1.0": [
      { filename: "demo-1.0-py3-none-any.whl", url: `${b}/f/demo-1.0-py3-none-any.whl`, digests: { sha256: sha256(whl) } },
      { filename: "demo-1.0.tar.gz", url: `${b}/f/demo-1.0.tar.gz`, digests: { sha256: sha256(sdist) }, yanked: true },
      { filename: "demo-1.0.win32.exe", url: `${b}/f/demo-1.0.win32.exe`, digests: { sha256: sha256(Buffer.from("x")) } },
    ] } } },
    "/pypi/demo/1.0/json": { body: { info: { author: "Taro", author_email: "t@example.com" } } },
    "/f/demo-1.0-py3-none-any.whl": { body: whl },
    "/f/demo-1.0.tar.gz": { body: sdist },
  }));
  try {
    const out = newOut();
    const r = await run(srv.base, ["--registry", "pypi", "--name", "demo", "--out", out]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(read(out, "1.0", "demo-1.0-py3-none-any.whl", "demo", "__init__.py"), "a = 1\n");
    assert.equal(read(out, "1.0", "demo-1.0-py3-none-any.whl", "demo-1.0.dist-info", "METADATA"), "Name: demo\n");
    assert.equal(read(out, "1.0", "demo-1.0.tar.gz", "demo-1.0", "setup.py"), "print(1)\n");
    assert.match(r.stdout, /demo-1\.0\.win32\.exe: 対応しない形式/);
    assert.match(r.stdout, /demo-1\.0\.tar\.gz: 展開した（ファイル 1、取り下げた配布物）/);
    assert.equal(JSON.parse(read(out, "1.0", "registry-metadata.json")).author_email, "t@example.com");
  } finally {
    await srv.close();
  }
});

test("crates.io：API は1回だけ呼び、static の .crate を checksum で確かめて展開する。取り下げた版も取得する", async () => {
  const crate = (v) => gzipSync(tar([{ name: `demo-${v}/Cargo.toml`, data: `[package]\nname = "demo"\nversion = "${v}"\n` }]));
  const c1 = crate("0.1.0");
  const c2 = crate("0.2.0");
  const s = await registryWith(() => ({
    "/api/v1/crates/demo": { body: { crate: { num_versions: 2 }, versions: [
      { num: "0.2.0", checksum: sha256(c2), yanked: true, published_by: { login: "taro", name: "Taro", avatar: "x" } },
      { num: "0.1.0", checksum: sha256(c1), yanked: false, published_by: null },
    ] } },
    "/crates/demo/demo-0.1.0.crate": { body: c1 },
    "/crates/demo/demo-0.2.0.crate": { body: c2 },
  }));
  try {
    const out = newOut();
    const r = await run(s.base, ["--registry", "crates", "--name", "demo", "--out", out]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(read(out, "0.2.0", "demo-0.2.0.crate", "demo-0.2.0", "Cargo.toml"), /version = "0\.2\.0"/);
    assert.match(r.stdout, /^0\.2\.0: 展開した（取り下げた版）$/m);
    assert.deepEqual(JSON.parse(read(out, "0.2.0", "registry-metadata.json")).published_by, { login: "taro", name: "Taro" });
    assert.equal(s.requests.filter((q) => q.url.startsWith("/api/")).length, 1);
    assert.ok(s.requests.every((q) => q.userAgent === "repo-privacy-audit-fetch-packages"));
  } finally {
    await s.close();
  }
});

test("crates.io：403 は終了コード2、一覧が一部しか返らなければ終了コード1", async () => {
  const c1 = gzipSync(tar([{ name: "demo-0.1.0/Cargo.toml", data: "x" }]));
  const s = await registryWith(() => ({
    "/api/v1/crates/denied": { status: 403, body: "We require that all requests include a `User-Agent` header." },
    "/api/v1/crates/demo": { body: { crate: { num_versions: 5 }, versions: [{ num: "0.1.0", checksum: sha256(c1) }] } },
    "/crates/demo/demo-0.1.0.crate": { body: c1 },
  }));
  try {
    const denied = await run(s.base, ["--registry", "crates", "--name", "denied", "--out", newOut()]);
    assert.equal(denied.status, 2);
    assert.match(denied.stderr, /HTTP 403/);
    assert.match(denied.stderr, /User-Agent/);
    const partial = await run(s.base, ["--registry", "crates", "--name", "demo", "--out", newOut()]);
    assert.equal(partial.status, 1, partial.stdout + partial.stderr);
    assert.match(partial.stdout, /足りない版 4/);
  } finally {
    await s.close();
  }
});

test("展開先の外に書かず、リンク、予約名、大文字と小文字だけが違うパスの項目も書かない", async () => {
  const evil = gzipSync(tar([
    { name: "package/ok.txt", data: "ok" },
    { name: "../outside.txt", data: "x" },
    { name: "package/../../outside2.txt", data: "x" },
    { name: "/abs.txt", data: "x" },
    { name: "C:/drive.txt", data: "x" },
    { name: "package/a:b.txt", data: "x" },
    { name: "package/CON.txt", data: "x" },
    { name: "package/trail. ", data: "x" },
    { name: "package/link", type: "2", linkname: "../../outside3.txt" },
    { name: "package/hard", type: "1", linkname: "package/ok.txt" },
    { name: "package\\..\\back.txt", data: "x" },
    { name: "package/OK.TXT", data: "dup" },
  ]));
  const evilZip = zip([
    { name: "demo/ok.py", data: "ok" },
    { name: "../zip-outside.txt", data: "x" },
    { name: "/zip-abs.txt", data: "x" },
    { name: "demo/link", data: "../../zip-outside2.txt", mode: 0o120777 },
  ]);
  const s = await registryWith((b) => ({
    "/evil": { body: { versions: { "1.0.0": { dist: { tarball: `${b}/evil.tgz`, integrity: `sha512-${sha512b64(evil)}` } } } } },
    "/evil.tgz": { body: evil },
    "/pypi/evilzip/json": { body: { releases: { "1.0": [{ filename: "evilzip-1.0-py3-none-any.whl", url: `${b}/z.whl`, digests: { sha256: sha256(evilZip) } }] } } },
    "/pypi/evilzip/1.0/json": { body: { info: {} } },
    "/z.whl": { body: evilZip },
  }));
  try {
    const out = newOut();
    const r = await run(s.base, ["--registry", "npm", "--name", "evil", "--out", out]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const dest = join(out, "1.0.0", "evil.tgz");
    assert.deepEqual(readdirSync(join(dest, "package")).sort(), ["ok.txt"]);
    assert.deepEqual(readdirSync(dest), ["package"]);
    assert.deepEqual(readdirSync(dirname(out)), ["pkg"]);
    // 出力に示すのは先頭の10件まで。11件目（大文字と小文字だけが違う OK.TXT）は「ほか 1」になり、書かれていないことは readdirSync で確かめた。
    assert.match(r.stdout, /書かなかった項目 11: .* ほか 1）$/m);
    for (const reason of ["（..）", "（絶対パス）", "（ドライブ名）", "（: を含む）", "（Windows の予約名）", "（末尾が . か空白）", "（シンボリックリンク）", "（ハードリンク）", "（\\ を含む）"]) {
      assert.ok(r.stdout.includes(reason), `${reason} が無い:\n${r.stdout}`);
    }

    const zout = newOut();
    const z = await run(s.base, ["--registry", "pypi", "--name", "evilzip", "--out", zout]);
    assert.equal(z.status, 0, z.stdout + z.stderr);
    assert.deepEqual(readdirSync(join(zout, "1.0", "evilzip-1.0-py3-none-any.whl", "demo")), ["ok.py"]);
    assert.deepEqual(readdirSync(dirname(zout)), ["pkg"]);
    assert.match(z.stdout, /書かなかった項目 3: /);
  } finally {
    await s.close();
  }
});

test("pax の拡張ヘッダと GNU の長い名前のパスを読む", async () => {
  const long = `package/${"d".repeat(120)}/file.txt`;
  const tgz = gzipSync(tar([
    { name: "PaxHeader", type: "x", data: paxRecord("path", "package/pax-name.txt") },
    { name: "package/short.txt", data: "pax" },
    { name: "././@LongLink", type: "L", data: `${long}\0` },
    { name: "package/trunc", data: "gnu" },
    { name: "pax_global_header", type: "g", data: paxRecord("comment", "x") },
    { name: "file.txt", prefix: "package/pre", data: "ustar" },
  ]));
  const s = await registryWith((b) => ({
    "/names": { body: { versions: { "1.0.0": { dist: { tarball: `${b}/n.tgz` } } } } },
    "/n.tgz": { body: tgz },
  }));
  try {
    const out = newOut();
    const r = await run(s.base, ["--registry", "npm", "--name", "names", "--out", out]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const dest = join(out, "1.0.0", "n.tgz", "package");
    assert.equal(read(dest, "pax-name.txt"), "pax");
    assert.equal(read(dest, "d".repeat(120), "file.txt"), "gnu");
    assert.equal(read(dest, "pre", "file.txt"), "ustar");
    assert.match(r.stdout, /ハッシュ値が無いので確かめていない/);
  } finally {
    await s.close();
  }
});

test("ハッシュ値の不一致、404、上限の超過は、その版だけを失敗にして終了コード1", async () => {
  const good = gzipSync(tar([{ name: "package/a.txt", data: "a" }]));
  const big = gzipSync(tar([{ name: "package/big.txt", data: "z".repeat(50_000) }]));
  const s = await registryWith((b) => ({
    "/mixed": { body: { versions: {
      "1.0.0": { dist: { tarball: `${b}/good.tgz`, integrity: `sha512-${sha512b64(good)}` } },
      "1.1.0": { dist: { tarball: `${b}/good.tgz`, integrity: `sha512-${sha512b64(Buffer.from("other"))}` } },
      "1.2.0": { dist: { tarball: `${b}/missing.tgz` } },
      "1.3.0": { dist: { tarball: `${b}/big.tgz` } },
    } } },
    "/good.tgz": { body: good },
    "/big.tgz": { body: big },
  }));
  try {
    const out = newOut();
    const r = await run(s.base, ["--registry", "npm", "--name", "mixed", "--out", out, "--max-bytes", "20000", "--version", "1.0.0", "--version", "1.1.0", "--version", "1.2.0", "--version", "1.3.0", "--version", "9.9.9"]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /^取得: npm mixed 5 版（成功 1、失敗 4）$/m);
    assert.match(r.stdout, /good\.tgz: 失敗（ハッシュ値が一致しない）/);
    assert.match(r.stdout, /missing\.tgz: 失敗（HTTP 404）/);
    assert.match(r.stdout, /big\.tgz: 失敗（展開した大きさが上限（20000 バイト）を超えた）/);
    assert.match(r.stdout, /^9\.9\.9: 失敗（レジストリの一覧に無い）$/m);
    assert.equal(read(out, "1.0.0", "good.tgz", "package", "a.txt"), "a");
  } finally {
    await s.close();
  }
});

test("--out に中身があるとき、使い方の誤り、版の一覧を取得できないときは終了コード2", async () => {
  const s = await registryWith(() => ({}));
  try {
    const full = newOut();
    mkdirSync(full, { recursive: true });
    writeFileSync(join(full, "old.txt"), "x");
    assert.equal((await run(s.base, ["--registry", "npm", "--name", "x", "--out", full])).status, 2);
    assert.equal((await run(s.base, ["--registry", "cpan", "--name", "x", "--out", newOut()])).status, 2);
    const missing = await run(s.base, ["--registry", "npm", "--name", "nothing", "--out", newOut()]);
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /版の一覧を取得できない: HTTP 404/);
  } finally {
    await s.close();
  }
});
