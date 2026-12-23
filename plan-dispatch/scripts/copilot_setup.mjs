#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ngram
//
// plan-dispatch のリーダーが、Copilot のワーカーのセットアップ（plan/.dispatch/copilot/ のコピー、利用者の任意のフック、
// 読み込んだ Skill、mod）が古くなっていないかを点検するためのスクリプト。
// 依存パッケージは無く、Node.js 18 以降の標準機能だけで動く。
//
// 使い方: node copilot_setup.mjs <ルート> <チームID> [--items copies|all] [--prepare] [--fix] [--force <項目,...>] [--remote]
//
// - <ルート>：plan/.dispatch/ のあるディレクトリ（gitのメインの作業ツリーのルート）
// - --items：copies はコピーの項目だけ、all（既定）はすべて
// - --prepare：--copilot の準備のとき。自動の承認と Node.js を、利用者に促す項目にする
// - --fix：action が auto のコピーを入れ替え、setup.json に記録する。Copilot が作業していないことは、リーダーが先に確かめる
// - --force：利用者が上書きしてよいと答えたコピーの項目（copy:worker.md など）を、--fix と合わせて入れ替える
// - --remote：Skill 自体と mod も点検する。GitHub から読むのは24時間に1回まで（環境変数 PLAN_DISPATCH_REMOTE_CHECK が 0 なら読まない）
//
// 点検する Skill は、このスクリプトのあるディレクトリの Skill（リーダーが読み込んだもの）だけで、ほかの場所のコピーは探さない。
//
// 出力：項目ごとに1行のJSON。plan/.dispatch/copilot/ が無ければ、何も出力しない。
//   {"item":"copy:worker.md","state":"stale","action":"auto"|"user"|"none","detail":"…"}（入れ替えた項目には "fixed":true）
// 終了コード：0は点検した（古い項目の有無は問わない）、1は引数の誤りか team.json を読めない。
//
// 書くのは、--fix と --remote のときの plan/.dispatch/copilot/ だけ。~/.copilot/、~/.claude/、VS Code の設定は読むだけにする。
//
// テストと、場所が違う環境のための環境変数：
//   COPILOT_HOME（既定は ~/.copilot）、PLAN_DISPATCH_VSCODE_SETTINGS（VS Code の settings.json）、
//   PLAN_DISPATCH_CLAUDE（claude のコマンド。.mjs なら Node.js で実行する）、
//   PLAN_DISPATCH_GITHUB_URL（GitHub の代わりに読む URL。その下の /api、/raw、/web を使う）

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";
import { asksOf, dispatchDir, isoNow, readTeam, retryTransient, withLock, writeJsonAtomic } from "./team_file.mjs";

const USAGE =
  "使い方: node copilot_setup.mjs <ルート> <チームID> [--items copies|all] [--prepare] [--fix] [--force <項目,...>] [--remote]";
const REPO = "ngram/skills";
const SKILL = "plan-dispatch";
const MOD = "plan-dispatch-view";
const SKILL_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// コピーの名前と、Skill のディレクトリの元のファイル。
const COPIES = {
  "worker.md": "assets/copilot-worker.md",
  "wait_message.mjs": "scripts/wait_message.mjs",
  "copilot_status.mjs": "scripts/copilot_status.mjs",
  "stop_hook.mjs": "scripts/stop_hook.mjs",
};
const REMOTE_TTL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10000;
const CLAUDE_TIMEOUT_MS = 20000;
// GitHub の比較の API が返すファイルの数の上限。これに届いていたら、一覧が切れているとみなす。
const COMPARE_MAX_FILES = 300;

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const slash = (p) => p.replace(/\\/gu, "/");

// 読めなければ null。Windows で、ほかのプロセスが置き換えている途中に出る一時的なエラー（team_file.mjs の TRANSIENT_CODES）は、取り直す。
const readOrNull = (path) => {
  try {
    return retryTransient(() => readFileSync(path));
  } catch {
    return null;
  }
};

// ---- 入れ方 ----

// Skill のディレクトリのパスから、入れ方を見分ける。更新のたびに変わる部分（世代、バージョン）は source に含めない。
function installOf(dir) {
  const p = slash(dir);
  if (/\/plugins\/synced\/[^/]+\/[^/]+\/skills\/[^/]+$/u.test(p) || /\/skills\/synced\/[^/]+\/[^/]+$/u.test(p)) return { kind: "synced", source: "synced" };
  const m = p.match(/\/plugins\/cache\/([^/]+)\/([^/]+)\/([^/]+)(?:\/plan-dispatch)?$/u);
  if (m) return { kind: "plugin", source: `plugin:${m[2]}@${m[1]}`, marketplace: m[1], plugin: m[2], version: m[3] };
  // 開発中の Skill は、リポジトリの直下にある（利用者のプロジェクトの .claude/skills/ に入れたものと区別する）。
  if (existsSync(join(dir, "..", ".git"))) return { kind: "repo", source: `repo:${p}` };
  return { kind: "dir", source: `dir:${p}` };
}

const updateSteps = (install) => {
  if (install.kind === "plugin")
    return `ターミナルで claude plugin marketplace update ${install.marketplace} と claude plugin update ${install.plugin}@${install.marketplace} を実行する`;
  if (install.kind === "synced")
    return `https://github.com/${REPO}/releases/latest の ${SKILL}.skill を、claude.ai の Customize > Skills で入れ直す`;
  return "README のインストールの節の、入れたときと同じ方法で入れ直す";
};

// ---- コピー ----

// 一時ファイルに書いてから名前を変える（Copilot が書きかけのファイルを読まないため）。失敗したら、元のファイルを残して例外を投げる。
// 名前を変えるのが一時的なエラー（team_file.mjs の TRANSIENT_CODES）で失敗したら、retryTransient 関数で取り直す。
function replaceFile(path, buf) {
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, buf);
    retryTransient(() => renameSync(tmp, path));
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

// 古いコピーを、尋ねずに入れ替えてよいか。よければ null、よくなければ理由を返す。
function staleBlocker(record, install) {
  if (record.source !== install.source) return `別の入れ方の Skill（${record.source}）から置かれた`;
  if (record.skillDir === slash(SKILL_DIR)) return null;
  // 更新のたびにパスが変わるので、今の Skill がコピーのあとに置かれたかで見分ける。前から動いているリーダーが、新しいコピーを古いものに戻さないため。
  // 見るのは scripts/ の日時にする。Skill のディレクトリの直下には、プラグインの管理のファイルがあとから足されることがある。
  if (statSync(join(SKILL_DIR, "scripts")).mtimeMs > Date.parse(record.copiedAt)) return null;
  return "今の Skill より新しい Skill から置かれた可能性がある";
}

function checkCopies(dir, setup, install, { fix, force }) {
  const out = [];
  const records = {};
  for (const [name, from] of Object.entries(COPIES)) {
    const item = `copy:${name}`;
    const source = readOrNull(join(SKILL_DIR, from));
    if (source === null) {
      out.push({ item, state: "unknown", action: "none", detail: `元のファイルを読めない: ${join(SKILL_DIR, from)}` });
      continue;
    }
    const path = join(dir, name);
    const copy = readOrNull(path);
    const want = sha256(source);
    const record = setup.files?.[name];
    const newRecord = { sha256: want, source: install.source, skillDir: slash(SKILL_DIR), copiedAt: isoNow() };
    let r;
    if (copy === null && existsSync(path)) {
      out.push({ item, state: "unknown", action: "none", detail: `コピーを読めない: ${path}` });
      continue;
    }
    if (copy === null) r = { state: "missing", action: "auto", detail: "コピーが無い" };
    else if (copy.equals(source)) r = { state: "ok", action: "none", detail: "" };
    else if (typeof record?.sha256 !== "string") r = { state: "differs", action: "user", detail: "Skill のファイルと違う。記録が無いので、古いのか手で変えられたのかは分からない。上書きしてよいかを尋ねる" };
    else if (sha256(copy) !== record.sha256) r = { state: "modified", action: "user", detail: "置いたあとに手で変えられた。上書きしてよいかを尋ねる" };
    else {
      const why = staleBlocker(record, install);
      r = why === null ? { state: "stale", action: "auto", detail: "Skill が更新され、コピーが古い" } : { state: "stale", action: "user", detail: `Skill のファイルと違う。${why}。上書きしてよいかを尋ねる` };
    }
    if (fix && (r.action === "auto" || (r.action === "user" && force.has(item)))) {
      try {
        replaceFile(path, source);
        records[name] = newRecord;
        r = { state: "ok", action: "none", detail: `入れ替えた（前の状態：${r.state}）`, fixed: true };
      } catch (err) {
        r = { ...r, action: "user", detail: `入れ替えに失敗した（${err?.message ?? err}）。前のコピーを残した` };
      }
    } else if (fix && r.state === "ok" && record?.sha256 !== want) {
      records[name] = newRecord;
    }
    out.push({ item, ...r });
  }
  return { out, records };
}

// ---- 利用者のフックと設定 ----

const copyCommand = (from, to) =>
  process.platform === "win32" ? `Copy-Item -LiteralPath '${from.replace(/'/gu, "''")}' -Destination '${to.replace(/'/gu, "''")}'` : `cp '${from.replace(/'/gu, "'\\''")}' '${to.replace(/'/gu, "'\\''")}'`;

function checkHook() {
  const script = (state, action, detail) => ({ item: "hook:script", state, action, detail });
  const config = (state, action, detail) => ({ item: "hook:config", state, action, detail });
  const hooks = join(process.env.COPILOT_HOME || join(homedir(), ".copilot"), "hooks");
  const path = join(hooks, "plan-dispatch.json");
  // 設定が無ければ、フックは動かない。スクリプトだけが残っていても促さない。
  if (!existsSync(path)) return [script("absent", "none", "フックを置いていない（任意）"), config("absent", "none", "フックを置いていない（任意）")];
  let entries;
  try {
    entries = JSON.parse(readFileSync(path, "utf8")).hooks.agentStop;
    if (!Array.isArray(entries)) throw new Error("hooks.agentStop が配列でない");
  } catch (err) {
    const detail = `${path} を読めない（${err?.message ?? err}）`;
    return [script("unknown", "none", detail), config("unknown", "none", detail)];
  }
  const entry = entries.find((e) => typeof e?.command === "string" && /\.mjs\b/u.test(e.command));
  const m = entry?.command.match(/(?:"([^"]+\.mjs)"|'([^']+\.mjs)'|([^\s"']+\.mjs))(?:\s+(\d+))?\s*$/u);
  if (!m) {
    const detail = `${path} の agentStop から、スクリプトのパスを読み取れない`;
    return [script("unknown", "none", detail), config("unknown", "none", detail)];
  }
  const target = resolve(hooks, (m[1] ?? m[2] ?? m[3]).replace(/^~(?=[\\/])/u, () => homedir()));
  const from = join(SKILL_DIR, COPIES["stop_hook.mjs"]);
  const command = copyCommand(from, target);
  const current = readOrNull(target);
  if (current === null) return [script("absent", "none", `スクリプトが無い: ${target}`), config("mismatch", "user", `${path} のコマンドが指すファイルが無い。コピーするコマンド：${command}`)];
  const source = readOrNull(from);
  const scriptResult =
    source === null
      ? script("unknown", "none", `元のファイルを読めない: ${from}`)
      : current.equals(source)
        ? script("ok", "none", "")
        : script("stale", "user", `Skill のファイルと違う。コピーし直すコマンド：${command}`);
  const seconds = m[4] === undefined ? null : Number(m[4]);
  const configResult =
    seconds !== null && seconds === entry.timeoutSec
      ? config("ok", "none", "")
      : config("mismatch", "user", `${path} の timeoutSec（${entry.timeoutSec ?? "無し"}）と、コマンドの最後の秒数（${seconds ?? "無し"}）が違う。同じ値にし、Copilot の新しいセッションを開く`);
  return [scriptResult, configResult];
}

function vscodeSettings() {
  if (process.env.PLAN_DISPATCH_VSCODE_SETTINGS) return [process.env.PLAN_DISPATCH_VSCODE_SETTINGS];
  const base =
    process.platform === "win32"
      ? (process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"))
      : process.platform === "darwin"
        ? join(homedir(), "Library", "Application Support")
        : process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return ["Code", "Code - Insiders"].map((d) => join(base, d, "User", "settings.json"));
}

// コメントや末尾のカンマがあっても読めるように、JSON としては読まず、文字列で探す。規則の中では「.」が「\\.」と書かれる。
function checkAutoApprove(prepare) {
  const item = "vscode:auto-approve";
  let unreadable = null;
  for (const path of vscodeSettings()) {
    if (!existsSync(path)) continue;
    const buf = readOrNull(path);
    if (buf === null) unreadable = path;
    else if (/chat\.tools\.terminal\.autoApprove[\s\S]*wait_message\\*\.mjs/u.test(buf.toString("utf8"))) return { item, state: "ok", action: "none", detail: "" };
  }
  if (unreadable !== null) return { item, state: "unknown", action: "none", detail: `${unreadable} を読めない` };
  return { item, state: "absent", action: prepare ? "user" : "none", detail: "待機のスクリプトの自動の承認が無い（任意）。足し方は、README の「Copilotをワーカーに加える」にある" };
}

function checkNode(prepare) {
  const ok = Number(process.versions.node.split(".")[0]) >= 18;
  return { item: "node", state: ok ? "ok" : "old", action: !ok && prepare ? "user" : "none", detail: ok ? "" : `Node.js ${process.versions.node} は古い。18 以降が要る` };
}

// ---- 最新のリリースと main（--remote） ----

// ZIP の中身を、Skill のディレクトリからの相対パスと内容の対応表にする。
function unzip(buf, name) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd === -1) throw new Error("ZIP の形式ではない");
  const count = buf.readUInt16LE(eocd + 10);
  let pos = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) throw new Error("ZIP の中央ディレクトリが壊れている");
    const method = buf.readUInt16LE(pos + 10);
    const size = buf.readUInt32LE(pos + 20);
    const nameLength = buf.readUInt16LE(pos + 28);
    const local = buf.readUInt32LE(pos + 42);
    const path = buf.toString("utf8", pos + 46, pos + 46 + nameLength);
    pos += 46 + nameLength + buf.readUInt16LE(pos + 30) + buf.readUInt16LE(pos + 32);
    if (path.endsWith("/")) continue;
    if (!path.startsWith(`${name}/`)) throw new Error(`ルートが ${name}/ ではないファイルがある: ${path}`);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    if (method === 0) files.set(path.slice(name.length + 1), Buffer.from(data));
    else if (method === 8) files.set(path.slice(name.length + 1), inflateRawSync(data));
    else throw new Error(`対応していない圧縮方式: ${method}（${path}）`);
  }
  return files;
}

function readTree(dir, base = dir, files = new Map()) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) readTree(p, base, files);
    else files.set(relative(base, p).split("\\").join("/"), readFileSync(p));
  }
  return files;
}

// 比べる前の正規化。SKILL.md は改行を LF にそろえ、frontmatter の「キー: "値"」の引用符を外す。
function normalize(path, buf) {
  if (path !== "SKILL.md") return buf;
  const lines = buf.toString("utf8").replace(/\r\n/g, "\n").split("\n");
  const end = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  for (let i = 1; i < end; i++) {
    lines[i] = lines[i].replace(/^([A-Za-z0-9_-]+):\s*"([^"]*)"\s*$/, "$1: $2").replace(/^([A-Za-z0-9_-]+):\s*'([^']*)'\s*$/, "$1: $2");
  }
  return Buffer.from(lines.join("\n"));
}

// SKILL.md の frontmatter と本文。
function splitFrontmatter(buf) {
  const text = buf.toString("utf8").replace(/\r\n/gu, "\n");
  const m = text.match(/^---\n([\s\S]*?)\n---\n/u);
  return m ? { front: m[1], body: text.slice(m[0].length) } : { front: "", body: text };
}

// 比べるファイルのハッシュ。README.md（利用者向けの説明）と、直下の「.」で始まるもの（プラグインの管理のファイル）は含めない。
// BODY は SKILL.md の本文だけのハッシュで、frontmatter を書き換える入れ方（gh skill）のときに使う。
const BODY = "SKILL.md#body";
function hashes(files) {
  const out = {};
  for (const [path, buf] of files) {
    if (path === "README.md" || path.startsWith(".")) continue;
    out[path] = sha256(normalize(path, buf));
    if (path === "SKILL.md") out[BODY] = sha256(splitFrontmatter(buf).body);
  }
  return out;
}

const githubUrl = (kind, path) => {
  const fake = process.env.PLAN_DISPATCH_GITHUB_URL;
  const base = fake ? `${fake}/${kind}` : { api: "https://api.github.com", raw: "https://raw.githubusercontent.com", web: "https://github.com" }[kind];
  return `${base}${path}`;
};

async function get(kind, path) {
  const url = githubUrl(kind, path);
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${url} が ${res.status} を返した`);
  return Buffer.from(await res.arrayBuffer());
}

const getJson = async (kind, path) => JSON.parse((await get(kind, path)).toString("utf8"));

// 最新のリリースのタグ。1回の実行で1度だけ読む。
let latest = null;
const latestTag = () =>
  (latest ??= getJson("api", `/repos/${REPO}/releases/latest`).then((r) => {
    if (!/^v\d+\.\d+\.\d+$/u.test(r.tag_name ?? "")) throw new Error("最新のリリースのタグを読み取れない");
    return r.tag_name;
  }));

// 記録が24時間以内で、same が真なら、それを使う。そうでなければ読み直す。
// 読めなかったときも checkedAt を書き、24時間は試し直さない。前に読めた内容（same のもの）は残す。
// base は、読めなかったときの記録にも残す値（比べたコミットなど）。
async function cached(remote, key, same, load, base = {}) {
  const old = remote[key];
  const usable = typeof old === "object" && old !== null && same(old);
  const age = usable ? Date.now() - Date.parse(old.checkedAt) : NaN;
  if (age >= 0 && age < REMOTE_TTL_MS) return old;
  try {
    remote[key] = { ...base, checkedAt: isoNow(), ...(await load()) };
  } catch (err) {
    const { error, ...rest } = usable ? old : {};
    remote[key] = { ...base, ...rest, checkedAt: isoNow(), error: String(err?.message ?? err) };
  }
  return remote[key];
}

// ngram プラグイン：入っているコミットと main を比べる。プラグインは main を取り込むので、リリースと比べると、最新でも違いが出るため。
async function checkSkillMain(remote, install) {
  const item = "skill";
  const commit = install.version;
  const unknown = (why) => ({ item, state: "unknown", action: "none", detail: `main と比べられない（${why}）` });
  if (!/^[0-9a-f]{7,40}$/u.test(commit)) return unknown(`プラグインのバージョン ${commit} がコミットの形でない`);
  const r = await cached(
    remote,
    "main",
    (x) => x.commit === commit,
    async () => {
      const c = await getJson("api", `/repos/${REPO}/compare/${commit}...main`);
      if (!Array.isArray(c.files) || typeof c.status !== "string") throw new Error("比較の結果の形が違う");
      const changed = c.files.flatMap((f) => [f.filename, f.previous_filename]).filter((p) => typeof p === "string" && p.startsWith(`${SKILL}/`) && p !== `${SKILL}/README.md`);
      return { status: c.status, files: [...new Set(changed)], truncated: c.files.length >= COMPARE_MAX_FILES };
    },
    { commit },
  );
  if (!Array.isArray(r.files)) return unknown(r.error ?? "比較の結果が無い");
  if (r.status === "identical") return { item, state: "ok", action: "none", detail: "" };
  if (r.status !== "ahead") return unknown(`入っているコミット ${commit} が main の履歴に無い`);
  if (r.files.length > 0)
    return { item, state: "old", action: "user", detail: `読み込んでいる Skill（${commit}）に、更新がある（違うファイル：${r.files.join("、")}）。更新するときは、${updateSteps(install)}` };
  if (r.truncated) return unknown("違うファイルが多く、一覧が途中で切れている");
  return { item, state: "ok", action: "none", detail: "" };
}

// ほかの入れ方：最新のリリースの .skill と比べる。古いのか新しいのかは見分けない。
async function checkSkillRelease(remote, install) {
  const item = "skill";
  const r = await cached(remote, "skill", () => true, async () => {
    const tag = await latestTag();
    return { tag, files: hashes(unzip(await get("web", `/${REPO}/releases/download/${tag}/${SKILL}.skill`), SKILL)) };
  });
  if (typeof r.files !== "object" || r.files === null) return { item, state: "unknown", action: "none", detail: `最新のリリースと比べられない（${r.error}）` };
  const tree = readTree(SKILL_DIR);
  const mine = hashes(tree);
  const skip = /^\s+github-[\w-]+:/mu.test(splitFrontmatter(tree.get("SKILL.md") ?? Buffer.alloc(0)).front) ? "SKILL.md" : BODY;
  const changed = [...new Set([...Object.keys(mine), ...Object.keys(r.files)])].filter((p) => p !== skip && mine[p] !== r.files[p]).map((p) => p.replace(/#body$/u, "")).sort();
  if (changed.length === 0) return { item, state: "ok", action: "none", detail: "" };
  return {
    item,
    state: "differs",
    action: "user",
    detail: `読み込んでいる Skill が、最新のリリース（${r.tag}）と違う（違うファイル：${changed.join("、")}）。古いとは限らず、プラグインで入れたときと、main から作った .skill を入れたときは、リリースより新しい可能性がある。更新するかは利用者が決める。更新するときは、${updateSteps(install)}`,
  };
}

// claude plugin list --json の、有効な mod のうち最も高いバージョン。入っていないか無効なら null。
function installedMod() {
  const cmd = process.env.PLAN_DISPATCH_CLAUDE || "claude";
  const args = ["plugin", "list", "--json"];
  const opts = { encoding: "utf8", timeout: CLAUDE_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, windowsHide: true };
  let r = /\.m?js$/u.test(cmd) ? spawnSync(process.execPath, [cmd, ...args], opts) : spawnSync(cmd, args, opts);
  // npm で入れた Windows の claude は claude.cmd で、シェルを通さないと実行できない。
  if (r.error?.code === "ENOENT" && process.platform === "win32" && cmd === "claude") r = spawnSync("claude plugin list --json", { ...opts, shell: true });
  if (r.error) throw new Error(`claude を実行できない: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`claude plugin list が終了コード ${r.status} で終わった`);
  const list = JSON.parse(r.stdout);
  if (!Array.isArray(list)) throw new Error("claude plugin list の出力の形が違う");
  const versions = list.filter((p) => typeof p?.id === "string" && p.id.startsWith(`${MOD}@`) && p.enabled === true).map((p) => String(p.version));
  return versions.sort(compareNumbers).at(-1) ?? null;
}

function compareNumbers(a, b) {
  const [x, y] = [a, b].map((v) => v.split(".").map((n) => Number.parseInt(n, 10) || 0));
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

async function checkMod(remote) {
  const item = "mod";
  let installed;
  try {
    installed = installedMod();
  } catch (err) {
    return { item, state: "unknown", action: "none", detail: String(err?.message ?? err) };
  }
  if (installed === null) return { item, state: "absent", action: "none", detail: `${MOD} は入っていないか、無効（任意）` };
  if (!/^\d+\.\d+\.\d+/u.test(installed)) return { item, state: "unknown", action: "none", detail: `入っているバージョン ${installed} を比べられない` };
  const r = await cached(remote, "mod", () => true, async () => {
    const tag = await latestTag();
    const { version } = await getJson("raw", `/${REPO}/${tag}/mods/${MOD}/.claude-plugin/plugin.json`);
    if (!/^\d+\.\d+\.\d+/u.test(version ?? "")) throw new Error("plugin.json の version を読み取れない");
    return { tag, version };
  });
  if (typeof r.version !== "string") return { item, state: "unknown", action: "none", detail: `最新のリリースと比べられない（${r.error}）` };
  if (compareNumbers(installed, r.version) >= 0) return { item, state: "ok", action: "none", detail: "" };
  return {
    item,
    state: "old",
    action: "user",
    detail: `${MOD} ${installed} は、最新のリリース（${r.tag}）の ${r.version} より古い。ターミナルで claude plugin marketplace update ngram-skills と claude plugin update ${MOD}@ngram-skills を実行し、VS Code のウィンドウを再読み込みする`,
  };
}

async function checkRemote(remote, install) {
  if (process.env.PLAN_DISPATCH_REMOTE_CHECK === "0")
    return ["skill", "mod"].map((item) => ({ item, state: "skipped", action: "none", detail: "PLAN_DISPATCH_REMOTE_CHECK が 0" }));
  const skill =
    install.kind === "repo"
      ? { item: "skill", state: "skipped", action: "none", detail: "開発中の Skill（リポジトリの作業ツリー）" }
      : await (install.kind === "plugin" && install.plugin === "ngram" ? checkSkillMain(remote, install) : checkSkillRelease(remote, install));
  return [skill, await checkMod(remote)];
}

// ---- 促した項目の記録 ----

// 同じ項目を重ねて促さない。team.json の asks[] の「[setup:<項目>]」の事項のうち最も新しいものが、
// 「今は直さない」と答え済みか、保留か、まだ答えていないなら、action を none にする。「直した」なら、また古くなれば促す。
function applyAsks(result, team) {
  if (result.action !== "user") return result;
  const ask = asksOf(team).filter((a) => typeof a.text === "string" && a.text.startsWith(`[setup:${result.item}]`)).at(-1);
  if (ask === undefined) return result;
  const answer = typeof ask.answer === "string" ? ask.answer : "";
  const why = ask.heldAs ? `${ask.heldAs} に保留した` : answer === "" ? "尋ねて、答えを待っている" : answer.startsWith("今は直さない") ? "「今は直さない」と答えた" : null;
  return why === null ? result : { ...result, action: "none", detail: `${result.detail}（${ask.id}：${why}）` };
}

// ---- 実行 ----

function parseArgs(argv) {
  const opts = { items: "all", prepare: false, fix: false, force: new Set(), remote: false };
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--prepare" || a === "--fix" || a === "--remote") opts[a.slice(2)] = true;
    else if (a === "--items" && ["copies", "all"].includes(argv[i + 1])) opts.items = argv[++i];
    else if (a === "--force" && argv[i + 1] !== undefined) opts.force = new Set(argv[++i].split(","));
    else if (a.startsWith("--")) return null;
    else pos.push(a);
  }
  const known = Object.keys(COPIES).map((n) => `copy:${n}`);
  if (pos.length !== 2 || !/^[\w.-]+$/u.test(pos[1]) || [...opts.force].some((x) => !known.includes(x)) || (opts.force.size > 0 && !opts.fix)) return null;
  return { root: pos[0], teamId: pos[1], ...opts };
}

// setup.json を読む。戻り値は { data, error, broken }。
// - 無ければ、記録が無いもの（data は {}）として扱う
// - 読めなければ（権限が無い、ディレクトリがある、取り直しても一時的なエラーが続くなど）、error にパスとエラーを入れる。
//   書き戻さない。読めない中身を {} として書き戻すと、ほかの記録が消えるため
// - 読めたが壊れていれば（JSON でない、オブジェクトでない）、記録が無いものとして扱い、broken に理由を入れる。
//   壊れた中身からは記録を取り出せないので、--fix で新しい記録に書き直して直す
// 一時的なエラーは取り直す。
function readSetup(path) {
  let text;
  try {
    text = retryTransient(() => readFileSync(path, "utf8"));
  } catch (err) {
    if (err?.code === "ENOENT") return { data: {}, error: null, broken: null };
    return { data: {}, error: `${path} を読めない（${err?.code ? `${err.code}: ` : ""}${err?.message ?? err}）`, broken: null };
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    return { data: {}, error: null, broken: `JSON でない（${err?.message ?? err}）` };
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) return { data: {}, error: null, broken: "JSON のオブジェクトでない" };
  return { data, error: null, broken: null };
}

async function main(argv) {
  const args = parseArgs(argv);
  if (args === null) {
    console.error(USAGE);
    return 1;
  }
  const dir = join(dispatchDir(args.root), "copilot");
  if (!existsSync(dir)) return 0;
  let team;
  try {
    team = readTeam(args.root, args.teamId);
  } catch (err) {
    console.error(err.message);
    return 1;
  }
  const setupPath = join(dir, "setup.json");
  const read = readSetup(setupPath);
  // 読めなくても、記録が無いものとして点検は続ける。記録が無いと、手で変えたかもしれないコピーは利用者に尋ねる項目になり、上書きされない。
  if (read.error) console.error(`${read.error}。記録が無いものとして点検し、setup.json には書かない`);
  if (read.broken) console.error(`${setupPath} が壊れている（${read.broken}）。記録が無いものとして点検し、--fix のときは新しい記録に書き直す`);
  const setup = read.data;
  const install = installOf(SKILL_DIR);
  const { out, records } = checkCopies(dir, setup, install, args);
  const remote = typeof setup.remote === "object" && setup.remote !== null ? { ...setup.remote } : {};
  const before = JSON.stringify(remote);
  if (args.items === "all") {
    out.push(...checkHook(), checkAutoApprove(args.prepare), checkNode(args.prepare));
    if (args.remote) out.push(...(await checkRemote(remote, install)));
  }
  const remoteChanged = JSON.stringify(remote) !== before;
  if (!read.error && (Object.keys(records).length > 0 || remoteChanged)) {
    try {
      withLock(setupPath, () => {
        // ロックを取るまでに、ほかのリーダーが書いた記録を残すため、読み直す。読めなければ書かない。
        const again = readSetup(setupPath);
        if (again.error) throw new Error(again.error);
        const now = again.data;
        writeJsonAtomic(setupPath, { ...now, version: 1, files: { ...now.files, ...records }, ...(remoteChanged ? { remote } : {}) });
      });
    } catch (err) {
      // 点検の結果は使えるので、記録できなくても出力する。次の点検で書き直す。
      console.error(`setup.json に記録できない: ${err?.message ?? err}`);
    }
  }
  for (const r of out) console.log(JSON.stringify(applyAsks(r, team)));
  return 0;
}

process.exitCode = await main(process.argv.slice(2));
