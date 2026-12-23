// plan-dispatch/scripts/copilot_setup.mjs の動作確認。node --test tests/*.test.mjs で実行する。
// 一時的なディレクトリに、入れ方ごとのパスの形で Skill をコピーし、そのコピーのスクリプトを子プロセスで実行する。
// フック、VS Code の設定、claude のコマンド、GitHub は環境変数で差し替え、実物のファイルとネットワークを使わない
// （GitHub の代わりは、このテストのプロセスが 127.0.0.1 で動かすサーバー）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SKILL = join(dirname(fileURLToPath(import.meta.url)), "..", "plan-dispatch");
const TEAM = "t1";
const COPIES = { "worker.md": "assets/copilot-worker.md", "wait_message.mjs": "scripts/wait_message.mjs", "copilot_status.mjs": "scripts/copilot_status.mjs", "stop_hook.mjs": "scripts/stop_hook.mjs" };
const SHA1 = "4819b36dfbea";
const SHA2 = "f4e69914570b";
const PLACES = {
  ngram: (v = SHA1) => `.claude/plugins/cache/ngram-skills/ngram/${v}/plan-dispatch`,
  single: (v = "1.0.0") => `.claude/plugins/cache/ngram-skills/plan-dispatch/${v}`,
  synced: (g = "") => `.claude/plugins/synced/id1/plan-dispatch${g}/skills/plan-dispatch`,
  oldSynced: () => ".claude/skills/synced/id1/plan-dispatch",
  dir: () => ".claude/skills/plan-dispatch",
  repo: () => "repo-skills/plan-dispatch",
};

// 圧縮しない ZIP。
function zip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [path, buf] of files) {
    const name = Buffer.from(path);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt32LE(buf.length, 18);
    local.writeUInt32LE(buf.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt32LE(buf.length, 20);
    central.writeUInt32LE(buf.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, buf);
    centrals.push(central, name);
    offset += 30 + name.length + buf.length;
  }
  const central = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}

function tree(dir, base = "") {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? tree(join(dir, e.name), `${base}${e.name}/`) : [[`${base}${e.name}`, readFileSync(join(dir, e.name))]]));
}

const release = (edit = {}) => zip(tree(SKILL).map(([p, b]) => [`plan-dispatch/${p}`, edit[p] ?? b]));

// 一時的な環境。places は、Skill を置く場所（PLACES の値）。
function setup(t, ...places) {
  const base = mkdtempSync(join(tmpdir(), "plan-dispatch-copilot-setup-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "project");
  const dir = join(root, "plan", ".dispatch", "copilot");
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(root, "plan", ".dispatch", TEAM), { recursive: true });
  const env = {
    base,
    root,
    dir,
    hooks: join(base, "copilot", "hooks"),
    settings: join(base, "settings.json"),
    skill: (place) => join(base, place),
    put(place) {
      cpSync(SKILL, join(base, place), { recursive: true });
      return join(base, place);
    },
    team: (asks = []) => writeFileSync(join(root, "plan", ".dispatch", TEAM, "team.json"), JSON.stringify({ version: 1, teamId: TEAM, asks })),
    record: () => JSON.parse(readFileSync(join(dir, "setup.json"), "utf8")),
    vars: {},
  };
  env.team();
  mkdirSync(env.hooks, { recursive: true });
  for (const p of places) env.put(p);
  return env;
}

function run(env, place, ...args) {
  const vars = { ...process.env, COPILOT_HOME: join(env.base, "copilot"), PLAN_DISPATCH_VSCODE_SETTINGS: env.settings, PLAN_DISPATCH_CLAUDE: join(env.base, "no-claude"), PLAN_DISPATCH_GITHUB_URL: "http://127.0.0.1:9", PLAN_DISPATCH_REMOTE_CHECK: "", ...env.vars };
  return new Promise((done) => {
    const p = spawn(process.execPath, [join(env.base, place, "scripts", "copilot_setup.mjs"), env.root, TEAM, ...args], { env: vars });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("close", (status) => {
      const items = stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l));
      done({ status, stdout, stderr, items, get: (item) => items.find((x) => x.item === item) });
    });
  });
}

// GitHub の代わり。routes はパスと、本文（Buffer かオブジェクト）か状態コード。
async function github(t, env, routes) {
  const hits = [];
  const server = createServer((req, res) => {
    hits.push(req.url);
    const r = routes[req.url];
    if (r === undefined || typeof r === "number") return res.writeHead(r ?? 404).end();
    res.end(Buffer.isBuffer(r) ? r : JSON.stringify(r));
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(() => server.close());
  env.vars.PLAN_DISPATCH_GITHUB_URL = `http://127.0.0.1:${server.address().port}`;
  return hits;
}
const LATEST = "/api/repos/ngram/skills/releases/latest";
const ASSET = "/web/ngram/skills/releases/download/v9.9.9/plan-dispatch.skill";
const PLUGIN = "/raw/ngram/skills/v9.9.9/mods/plan-dispatch-view/.claude-plugin/plugin.json";
const compare = (sha) => `/api/repos/ngram/skills/compare/${sha}...main`;
const routes = (extra = {}) => ({ [LATEST]: { tag_name: "v9.9.9" }, [ASSET]: release(), [PLUGIN]: { version: "0.5.7" }, ...extra });

function claude(env, list) {
  const path = join(env.base, "claude.mjs");
  writeFileSync(path, `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(join(env.base, "claude.log"))}, "x");\nconsole.log(${JSON.stringify(JSON.stringify(list))});\n`);
  env.vars.PLAN_DISPATCH_CLAUDE = path;
}
const mod = (version, enabled = true) => ({ id: "plan-dispatch-view@ngram-skills", version, enabled });

// Skill が更新されたことにする：worker.md の元を変え、置かれた日時を指定する。
function update(env, place, text, at) {
  const dir = env.put(place);
  writeFileSync(join(dir, "assets", "copilot-worker.md"), text);
  utimesSync(join(dir, "scripts"), at, at);
}
const later = () => new Date(Date.now() + 60000);
const earlier = () => new Date(Date.now() - 60000);
const pair = (r) => [r.state, r.action];

test("準備の --fix で4つのコピーを置いて記録し、そのあとは ok になる。点検だけなら何も書かない", async (t) => {
  const P = PLACES.ngram();
  const env = setup(t, P);
  const before = await run(env, P);
  assert.equal(before.status, 0, before.stderr);
  for (const n of Object.keys(COPIES)) assert.deepEqual(pair(before.get(`copy:${n}`)), ["missing", "auto"]);
  assert.deepEqual(readdirSync(env.dir), []);
  const fixed = await run(env, P, "--items", "copies", "--fix");
  assert.equal(fixed.items.length, 4);
  for (const [n, from] of Object.entries(COPIES)) {
    assert.deepEqual([...pair(fixed.get(`copy:${n}`)), fixed.get(`copy:${n}`).fixed], ["ok", "none", true]);
    assert.ok(readFileSync(join(env.dir, n)).equals(readFileSync(join(SKILL, from))));
    assert.equal(env.record().files[n].source, "plugin:ngram@ngram-skills");
  }
  assert.deepEqual(readdirSync(env.dir).sort(), [...Object.keys(COPIES), "setup.json"].sort());
  assert.ok((await run(env, P, "--items", "copies")).items.every((x) => x.state === "ok"));
});

test("更新でパスが変わっても、新しい Skill からは自動で入れ替え、古い Skill と別の入れ方からは尋ねる", async (t) => {
  for (const [a, b, source] of [
    [PLACES.ngram(SHA2), PLACES.ngram(SHA1), "plugin:ngram@ngram-skills"],
    [PLACES.single("1.0.0"), PLACES.single("1.0.1"), "plugin:plan-dispatch@ngram-skills"],
    [PLACES.synced("~g2"), PLACES.synced("~g3"), "synced"],
  ]) {
    const env = setup(t, a);
    utimesSync(join(env.skill(a), "scripts"), earlier(), earlier());
    await run(env, a, "--fix");
    update(env, b, "新しい手順\n", later());
    assert.deepEqual(pair((await run(env, b)).get("copy:worker.md")), ["stale", "auto"]);
    const others = JSON.stringify(env.record().files["stop_hook.mjs"]);
    const r = await run(env, b, "--items", "copies", "--fix");
    assert.equal(r.get("copy:worker.md").fixed, true);
    assert.equal(readFileSync(join(env.dir, "worker.md"), "utf8"), "新しい手順\n");
    assert.equal(env.record().files["worker.md"].source, source);
    // 入れ替えたファイルの記録だけが変わる。
    assert.equal(JSON.stringify(env.record().files["stop_hook.mjs"]), others);
    // 更新の前から動いているリーダーは、新しいコピーを古いものに戻さない。
    const old = await run(env, a, "--items", "copies", "--fix");
    assert.deepEqual(pair(old.get("copy:worker.md")), ["stale", "user"]);
    assert.equal(readFileSync(join(env.dir, "worker.md"), "utf8"), "新しい手順\n");
    // 別の入れ方の Skill からは、あとから置かれたものでも尋ねる。
    update(env, PLACES.dir(), "別の手順\n", later());
    assert.deepEqual(pair((await run(env, PLACES.dir(), "--fix")).get("copy:worker.md")), ["stale", "user"]);
  }
});

test("手で変えたコピーと、記録の無い違うコピーは上書きせず、--force で指定した項目だけを入れ替える", async (t) => {
  const P = PLACES.synced();
  const env = setup(t, P);
  await run(env, P, "--fix");
  writeFileSync(join(env.dir, "worker.md"), "手で変えた\n");
  writeFileSync(join(env.dir, "stop_hook.mjs"), "// 手で変えた\n");
  assert.deepEqual(pair((await run(env, P, "--fix")).get("copy:worker.md")), ["modified", "user"]);
  assert.equal(readFileSync(join(env.dir, "worker.md"), "utf8"), "手で変えた\n");
  const r = await run(env, P, "--fix", "--force", "copy:worker.md");
  assert.equal(r.get("copy:worker.md").fixed, true);
  assert.deepEqual(pair(r.get("copy:stop_hook.mjs")), ["modified", "user"]);

  for (const broken of [false, true]) {
    if (broken) writeFileSync(join(env.dir, "setup.json"), "{壊れた");
    else rmSync(join(env.dir, "setup.json"));
    const d = await run(env, P);
    assert.deepEqual(pair(d.get("copy:stop_hook.mjs")), ["differs", "user"]);
    assert.deepEqual(pair(d.get("copy:worker.md")), ["ok", "none"]);
  }
  // 元と同じコピーは、--fix で記録だけを足す。
  await run(env, P, "--fix");
  assert.deepEqual(Object.keys(env.record().files).sort(), ["copilot_status.mjs", "wait_message.mjs", "worker.md"]);
});

test("元のファイルが無い項目だけ unknown にする。copilot/ が無ければ何も出さず、引数の誤りと team.json が無いのは1", async (t) => {
  const P = PLACES.dir();
  const env = setup(t, P);
  rmSync(join(env.skill(P), "assets", "copilot-worker.md"));
  const r = await run(env, P);
  assert.deepEqual(pair(r.get("copy:worker.md")), ["unknown", "none"]);
  assert.deepEqual(pair(r.get("copy:wait_message.mjs")), ["missing", "auto"]);
  for (const bad of [["--unknown"], ["--items", "x"], ["--force", "copy:worker.md"], ["--fix", "--force", "copy:x"]]) assert.equal((await run(env, P, ...bad)).status, 1, bad.join(" "));
  rmSync(join(env.root, "plan", ".dispatch", TEAM, "team.json"));
  assert.equal((await run(env, P)).status, 1);
  rmSync(env.dir, { recursive: true });
  const none = await run(env, P, "--fix");
  assert.deepEqual([none.status, none.stdout, existsSync(env.dir)], [0, "", false]);
});

test("利用者のフックは、置いていなければ促さず、古い、指すファイルが無い、秒数が違うときだけ知らせ、書き換えない", async (t) => {
  const P = PLACES.ngram();
  const env = setup(t, P);
  const script = join(env.hooks, "plan-dispatch-stop-hook.mjs");
  const config = (command, timeoutSec = 900) => writeFileSync(join(env.hooks, "plan-dispatch.json"), JSON.stringify({ version: 1, hooks: { agentStop: [{ type: "command", command, timeoutSec }] } }));
  const states = async () => {
    const r = await run(env, P, "--fix");
    return [...pair(r.get("hook:script")), ...pair(r.get("hook:config"))];
  };
  writeFileSync(join(env.hooks, "orca.json"), "{}");
  assert.deepEqual(await states(), ["absent", "none", "absent", "none"]);
  config(`node ${script} 900`);
  assert.deepEqual(await states(), ["absent", "none", "mismatch", "user"]);
  cpSync(join(SKILL, "scripts", "stop_hook.mjs"), script);
  assert.deepEqual(await states(), ["ok", "none", "ok", "none"]);
  config(`node "${script}" 600`);
  assert.deepEqual(await states(), ["ok", "none", "mismatch", "user"]);
  config(`node ${script} 900`);
  writeFileSync(script, "// 古い\n");
  assert.deepEqual(await states(), ["stale", "user", "ok", "none"]);
  assert.equal(readFileSync(script, "utf8"), "// 古い\n");
  assert.match((await run(env, P)).get("hook:script").detail, /stop_hook\.mjs.*plan-dispatch-stop-hook\.mjs/u);
  // 別の名前で置いたフックも、設定のコマンドが指すファイルで比べる。
  cpSync(join(SKILL, "scripts", "stop_hook.mjs"), join(env.hooks, "my.mjs"));
  config(`node ${join(env.hooks, "my.mjs")} 900`);
  assert.deepEqual(await states(), ["ok", "none", "ok", "none"]);
  writeFileSync(join(env.hooks, "plan-dispatch.json"), "{");
  assert.deepEqual(await states(), ["unknown", "none", "unknown", "none"]);
});

test("自動の承認は、コメントのある設定でも文字列で探し、無いことを促すのは --prepare のときだけ", async (t) => {
  const P = PLACES.ngram();
  const env = setup(t, P);
  const state = async (...a) => pair((await run(env, P, ...a)).get("vscode:auto-approve"));
  assert.deepEqual(await state(), ["absent", "none"]);
  assert.deepEqual(await state("--prepare"), ["absent", "user"]);
  // README の例と同じ規則。
  const rule = readFileSync(join(SKILL, "README.md"), "utf8").match(/^"chat\.tools\.terminal\.autoApprove": \{[\s\S]*?^\}/mu)[0];
  writeFileSync(env.settings, `{\n  // コメント\n  ${rule},\n}\n`);
  assert.deepEqual(await state("--prepare"), ["ok", "none"]);
  assert.deepEqual(pair((await run(env, P)).get("node")), ["ok", "none"]);
});

test("ngram プラグインは main と比べ、plan-dispatch/ の README.md のほかに違いがあるときだけ old にする", async (t) => {
  const P = PLACES.ngram();
  const cases = [
    [{ status: "identical", files: [] }, "ok"],
    [{ status: "ahead", files: [{ filename: "README.md" }, { filename: "plan-dispatch/README.md" }, { filename: "plan-dispatch-x/a" }] }, "ok"],
    [{ status: "ahead", files: [{ filename: "plan-dispatch/SKILL.md" }] }, "old"],
    [{ status: "ahead", files: [{ filename: "x.md", previous_filename: "plan-dispatch/scripts/x.mjs" }] }, "old"],
    [{ status: "diverged", files: [{ filename: "plan-dispatch/SKILL.md" }] }, "unknown"],
    [{ status: "ahead", files: Array.from({ length: 300 }, (_, i) => ({ filename: `docs/${i}` })) }, "unknown"],
    [{ status: "ahead", files: Array.from({ length: 300 }, (_, i) => ({ filename: `plan-dispatch/${i}` })) }, "old"],
    [404, "unknown"],
    [403, "unknown"],
    [{ message: "x" }, "unknown"],
  ];
  for (const [body, want] of cases) {
    const env = setup(t, P);
    const hits = await github(t, env, { [compare(SHA1)]: body });
    const r = (await run(env, P, "--remote")).get("skill");
    assert.deepEqual(pair(r), [want, want === "old" ? "user" : "none"], JSON.stringify(body).slice(0, 80));
    assert.deepEqual(hits, [compare(SHA1)]);
    if (want === "old") assert.match(r.detail, /更新がある.*claude plugin marketplace update ngram-skills.*claude plugin update ngram@ngram-skills/u);
  }
  // バージョンがコミットの形でなければ、GitHub を読まない。
  const env = setup(t, PLACES.ngram("1.2.3"));
  const hits = await github(t, env, {});
  assert.deepEqual(pair((await run(env, PLACES.ngram("1.2.3"), "--remote")).get("skill")), ["unknown", "none"]);
  assert.deepEqual(hits, []);
});

test("main との比較は24時間に1回で、失敗しても試し直さず、プラグインが更新されてコミットが変われば読み直す", async (t) => {
  const [A, B] = [PLACES.ngram(SHA2), PLACES.ngram(SHA1)];
  const env = setup(t, A, B);
  const table = { [compare(SHA2)]: { status: "ahead", files: [{ filename: "plan-dispatch/SKILL.md" }] }, [compare(SHA1)]: 500 };
  const hits = await github(t, env, table);
  for (let i = 0; i < 2; i++) assert.equal((await run(env, A, "--remote")).get("skill").state, "old");
  assert.equal(hits.length, 1);
  for (let i = 0; i < 2; i++) assert.equal((await run(env, B, "--remote")).get("skill").state, "unknown");
  assert.equal(hits.length, 2);
  // 24時間が過ぎたら読み直す。
  const aged = env.record();
  aged.remote.main.checkedAt = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
  writeFileSync(join(env.dir, "setup.json"), JSON.stringify(aged));
  table[compare(SHA1)] = { status: "identical", files: [] };
  assert.equal((await run(env, B, "--remote")).get("skill").state, "ok");
  assert.equal(hits.length, 3);
});

test("ngram のほかの入れ方は最新のリリースと比べ、違えば古いとは限らないことと、入れ方ごとの更新の仕方を示す", async (t) => {
  const expected = {
    [PLACES.single()]: /claude plugin update plan-dispatch@ngram-skills/u,
    [PLACES.synced("~g3")]: /claude\.ai の Customize > Skills/u,
    [PLACES.oldSynced()]: /claude\.ai の Customize > Skills/u,
    [PLACES.dir()]: /README のインストールの節/u,
  };
  for (const [place, how] of Object.entries(expected)) {
    const env = setup(t, place);
    const hits = await github(t, env, routes());
    const md = join(env.skill(place), "SKILL.md");
    const text = readFileSync(md, "utf8");
    // 同期のコピーの name の引用符、README.md、プラグインの管理のファイルの違いは、違いに数えない。
    writeFileSync(md, text.replace("name: plan-dispatch", 'name: "plan-dispatch"'));
    writeFileSync(join(env.skill(place), "README.md"), "別の説明\n");
    writeFileSync(join(env.skill(place), ".orphaned_at"), "1");
    assert.deepEqual(pair((await run(env, place, "--remote")).get("skill")), ["ok", "none"], place);
    // gh skill が frontmatter に足すキーも、違いに数えない。
    writeFileSync(md, text.replace("\nlicense: MIT\n", "\nlicense: MIT\nmetadata:\n  github-repo: ngram/skills\n"));
    assert.equal((await run(env, place, "--remote")).get("skill").state, "ok");
    writeFileSync(md, `${text}\n足した行\n`);
    const r = (await run(env, place, "--remote")).get("skill");
    assert.deepEqual(pair(r), ["differs", "user"]);
    assert.match(r.detail, /v9\.9\.9.*SKILL\.md.*古いとは限らず/u);
    assert.match(r.detail, how);
    // 記録したリリースの内容と比べるので、更新すれば、読み直さなくても ok に変わる。
    writeFileSync(md, text);
    assert.equal((await run(env, place, "--remote")).get("skill").state, "ok");
    assert.equal(hits.length, 2);
  }
});

test("開発中の Skill は skipped。~/.claude が git の管理下でも、プラグインと見分ける", async (t) => {
  const env = setup(t, PLACES.repo(), PLACES.ngram(), PLACES.dir());
  mkdirSync(join(env.base, "repo-skills", ".git"));
  mkdirSync(join(env.base, ".claude", ".git"));
  await github(t, env, routes({ [compare(SHA1)]: { status: "identical", files: [] } }));
  assert.equal((await run(env, PLACES.repo(), "--remote")).get("skill").state, "skipped");
  assert.equal((await run(env, PLACES.ngram(), "--remote")).get("skill").state, "ok");
  assert.equal((await run(env, PLACES.dir(), "--remote")).get("skill").state, "ok");
});

test("別の場所の古い同期のコピーは、出力に出さない", async (t) => {
  const P = PLACES.ngram();
  const env = setup(t, P, PLACES.synced());
  writeFileSync(join(env.skill(PLACES.synced()), "SKILL.md"), "古い\n");
  await github(t, env, { [compare(SHA1)]: { status: "identical", files: [] } });
  const r = await run(env, P, "--fix", "--remote");
  assert.equal(r.get("skill").state, "ok");
  assert.doesNotMatch(r.stdout, /synced/u);
});

test("mod は、有効なもののうち最も高いバージョンをリリースと比べ、更新すれば24時間以内でも ok に変わる", async (t) => {
  const P = PLACES.ngram("x");
  const env = setup(t, P);
  const hits = await github(t, env, routes());
  const state = async () => pair((await run(env, P, "--remote")).get("mod"));
  assert.deepEqual(await state(), ["unknown", "none"]);
  for (const list of [[], [mod("0.5.0", false)]]) {
    claude(env, list);
    assert.deepEqual(await state(), ["absent", "none"]);
  }
  assert.equal(hits.length, 0);
  claude(env, [mod("0.5.6"), mod("0.5.9", false)]);
  const r = (await run(env, P, "--remote")).get("mod");
  assert.deepEqual(pair(r), ["old", "user"]);
  assert.match(r.detail, /claude plugin update plan-dispatch-view@ngram-skills/u);
  for (const v of [[mod("0.5.7")], [mod("0.5.6"), mod("0.5.10")]]) {
    claude(env, v);
    assert.deepEqual(await state(), ["ok", "none"]);
  }
  assert.deepEqual(hits, [LATEST, PLUGIN]);
});

test("リリースを読めなければ unknown にして24時間は試し直さず、前に読めた内容があればそれと比べる", async (t) => {
  const P = PLACES.synced();
  const env = setup(t, P);
  claude(env, [mod("0.5.6")]);
  const table = { [LATEST]: 403 };
  const hits = await github(t, env, table);
  for (let i = 0; i < 2; i++) {
    const r = await run(env, P, "--remote");
    assert.deepEqual([r.get("skill").state, r.get("mod").state, r.get("copy:worker.md").state], ["unknown", "unknown", "missing"]);
  }
  assert.equal(hits.length, 1);
  const age = () => {
    const s = env.record();
    for (const k of ["skill", "mod"]) s.remote[k].checkedAt = "2026-01-01T00:00:00.000Z";
    writeFileSync(join(env.dir, "setup.json"), JSON.stringify(s));
  };
  age();
  Object.assign(table, routes());
  assert.deepEqual(pair((await run(env, P, "--remote")).get("mod")), ["old", "user"]);
  age();
  table[LATEST] = 500;
  const r = await run(env, P, "--remote");
  assert.deepEqual([r.get("skill").state, r.get("mod").state], ["ok", "old"]);
});

test("PLAN_DISPATCH_REMOTE_CHECK=0 では、--remote でもネットワークと claude を使わない", async (t) => {
  const P = PLACES.ngram();
  const env = setup(t, P);
  claude(env, [mod("0.1.0")]);
  const hits = await github(t, env, routes());
  env.vars.PLAN_DISPATCH_REMOTE_CHECK = "0";
  const r = await run(env, P, "--remote");
  assert.deepEqual([...pair(r.get("skill")), ...pair(r.get("mod"))], ["skipped", "none", "skipped", "none"]);
  assert.deepEqual([hits.length, existsSync(join(env.base, "claude.log")), existsSync(join(env.dir, "setup.json"))], [0, false, false]);
  // --remote が無ければ、項目も出さない。
  env.vars.PLAN_DISPATCH_REMOTE_CHECK = "";
  assert.equal((await run(env, P)).get("skill"), undefined);
  assert.equal(hits.length, 0);
});

test("「今は直さない」、保留、未回答の項目は促さず、「直した」あとに違えばまた促す", async (t) => {
  const P = PLACES.ngram();
  const env = setup(t, P);
  await run(env, P, "--fix");
  writeFileSync(join(env.dir, "worker.md"), "手で変えた\n");
  const ask = (id, answer, more = {}) => ({ id, task: "", text: "[setup:copy:worker.md] 上書きしてよいか", answer, ...more });
  const action = async (asks) => {
    env.team(asks);
    return (await run(env, P, "--fix")).get("copy:worker.md").action;
  };
  assert.equal(await action([]), "user");
  assert.equal(await action([ask("Q01", "")]), "none");
  assert.equal(await action([ask("Q01", "今は直さない")]), "none");
  assert.equal(await action([ask("Q01", "", { heldAs: "TD01" })]), "none");
  assert.equal(await action([ask("Q01", "直した")]), "user");
  assert.equal(await action([ask("Q01", "今は直さない"), ask("Q02", "直した")]), "user");
  assert.equal(await action([{ ...ask("Q01", "今は直さない"), text: "[setup:copy:stop_hook.mjs] x" }]), "user");
  // 利用者が上書きしてよいと答えたら、--force で入れ替える。
  env.team([ask("Q01", "今は直さない")]);
  assert.equal((await run(env, P, "--fix", "--force", "copy:worker.md")).get("copy:worker.md").fixed, true);
});

// replaceFile 関数は、読み込むと main を実行するスクリプトの中にあり、差し替えて呼べない。そのため、名前を変える処理が
// retryTransient 関数を通ることをソースで確かめ、retryTransient が EACCES でも取り直すことを、直接呼んで確かめる。
test("コピーの置き換えは、名前を変えるのが一時的な EACCES、EPERM、EBUSY で失敗しても取り直す", async () => {
  const source = readFileSync(join(SKILL, "scripts", "copilot_setup.mjs"), "utf8");
  const body = source.match(/^function replaceFile\([\s\S]*?^\}$/mu)?.[0] ?? "";
  assert.match(body, /retryTransient\(\(\) => renameSync\(tmp, path\)\)/u);
  assert.doesNotMatch(source, /err\?\.code !== "EBUSY"/u);
  const { retryTransient, TRANSIENT_CODES } = await import(new URL("../plan-dispatch/scripts/team_file.mjs", import.meta.url).href);
  assert.deepEqual([...TRANSIENT_CODES].sort(), ["EACCES", "EBUSY", "EPERM"]);
  for (const code of TRANSIENT_CODES) {
    let n = 0;
    const r = retryTransient(() => {
      n += 1;
      if (n < 3) throw Object.assign(new Error(code), { code });
      return "renamed";
    }, { waitMs: 1 });
    assert.equal(r, "renamed", code);
    assert.equal(n, 3, code);
  }
});

test("setup.json は、無ければ記録が無いものとして書き、読めなければ点検を続けて書かず、壊れていれば警告して書き直す", async (t) => {
  const P = PLACES.synced();
  const env = setup(t, P);
  const path = join(env.dir, "setup.json");
  // 無い：記録が無いものとして点検し、--fix で作る。
  const absent = await run(env, P, "--fix");
  assert.equal(absent.status, 0, absent.stderr);
  assert.equal(absent.stderr, "");
  assert.deepEqual(Object.keys(env.record().files).sort(), Object.keys(COPIES).sort());

  // 読めない：setup.json の場所にディレクトリを置く（権限の変更は Windows で効かないことがあるため）。
  rmSync(path);
  mkdirSync(path);
  writeFileSync(join(path, "keep.txt"), "残す");
  rmSync(join(env.dir, "worker.md"));
  writeFileSync(join(env.dir, "stop_hook.mjs"), "// 手で変えた\n");
  const unreadable = await run(env, P, "--fix");
  assert.equal(unreadable.status, 0, unreadable.stderr);
  assert.match(unreadable.stderr, /setup\.json を読めない（EISDIR: .*）。記録が無いものとして点検し、setup\.json には書かない/u);
  assert.doesNotMatch(unreadable.stderr, /記録できない/u, "書こうとしない");
  // 記録を使わない項目と、記録が無くても決まる項目は、点検を続ける。
  assert.equal(unreadable.get("copy:worker.md").fixed, true);
  assert.deepEqual(pair(unreadable.get("copy:stop_hook.mjs")), ["differs", "user"]);
  assert.ok(unreadable.get("hook:config"));
  assert.deepEqual(readdirSync(path), ["keep.txt"]);
  assert.equal(readFileSync(join(path, "keep.txt"), "utf8"), "残す");
  assert.equal(existsSync(`${path}.lock`), false);

  // 壊れている：記録が無いものとして点検し、警告して、--fix で書き直す。
  rmSync(path, { recursive: true });
  writeFileSync(path, "[1, 2]");
  const broken = await run(env, P, "--fix");
  assert.equal(broken.status, 0, broken.stderr);
  assert.match(broken.stderr, /setup\.json が壊れている（JSON のオブジェクトでない）。記録が無いものとして点検し、--fix のときは新しい記録に書き直す/u);
  assert.equal(env.record().version, 1);
});
