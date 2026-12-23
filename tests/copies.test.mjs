// ほかのスクリプトの一部（主に git-commit/scripts/check_message.mjs）をコピーしたスクリプトが、元と同じかの確認。node --test tests/*.test.mjs で実行する。
// Skill のディレクトリは別々に配布されるので、ほかの Skill のスクリプトを import できない。そのため、使う側にコピーを置いている。

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ORIGINAL = "git-commit/scripts/check_message.mjs";

// コピーの一覧。from は元のファイル（省くと check_message.mjs）、names は元のトップレベルの定義の名前、to はコピー先のファイル。
const COPIES = [
  { names: ["WIDE_RANGES", "isFull"], to: ["readme-writing/scripts/readme_stats.mjs", "japanese-tech-writing/scripts/fix_spacing.mjs"] },
  { names: ["isJapanese"], to: ["japanese-tech-writing/scripts/fix_spacing.mjs"] },
  { names: ["width"], to: ["readme-writing/scripts/readme_stats.mjs"] },
  {
    names: ["JAPANESE", "PREDICATE_END", "NOUN_END", "TRAILER", "predicateEnding"],
    to: ["readme-writing/scripts/readme_stats.mjs", "scripts/sync-skills.mjs"],
  },
  { names: ["POLITE_END", "PADDING_END"], to: ["readme-writing/scripts/readme_stats.mjs"] },
  { from: "readme-writing/scripts/readme_stats.mjs", names: ["GENERATED_BEGIN", "GENERATED_END"], to: ["japanese-tech-writing/scripts/fix_spacing.mjs"] },
  { from: "scripts/check-skill-updates.mjs", names: ["unzip", "readTree", "normalize"], to: ["plan-dispatch/scripts/copilot_setup.mjs"] },
  {
    from: "spell-check/scripts/check_spelling.mjs",
    names: ["CONFIG_NAMES", "TYPOS_TABLE", "typosAvailable", "isTyposConfig", "repoTop"],
    to: ["spell-check/scripts/add_word.mjs"],
  },
];

// ファイルごとのコピーの一覧。from は元のファイル、to はコピー先のファイル。中身がすべて同じであることを確かめる。
const FILE_COPIES = [
  { from: "plan-create/scripts/check_markdown.mjs", to: ["plan-review/scripts/check_markdown.mjs", "readme-writing/scripts/check_markdown.mjs"] },
];

const read = (file) => readFileSync(join(ROOT, file), "utf8").replace(/\r\n?/gu, "\n");

// トップレベルの定義（1行の const、[ ] の表と { } のオブジェクトの const、function の本体）を名前で取り出す。無ければ null。
function definition(text, name) {
  const m = text.match(new RegExp(`^const ${name} = \\[[\\s\\S]*?^\\];$|^const ${name} = \\{[\\s\\S]*?^\\};$|^const ${name} = .*;$|^function ${name}\\([\\s\\S]*?^\\}$`, "mu"));
  return m ? m[0] : null;
}

// リポジトリのスクリプト（scripts/ と、各 Skill の scripts/ の .mjs）。
function scripts() {
  const dirs = ["scripts", ...readdirSync(ROOT, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules")
    .map((e) => `${e.name}/scripts`)
    .filter((d) => existsSync(join(ROOT, d)))];
  return dirs.flatMap((d) => readdirSync(join(ROOT, d)).filter((f) => f.endsWith(".mjs")).map((f) => `${d}/${f}`));
}

test("コピー先の定義は、元のスクリプトと同じ", () => {
  for (const { from = ORIGINAL, names, to } of COPIES) {
    const original = read(from);
    for (const name of names) {
      const want = definition(original, name);
      assert.ok(want, `${from} に ${name} が無い`);
      for (const file of to) {
        assert.equal(definition(read(file), name), want, `${file} の ${name} が ${from} と違う`);
      }
    }
  }
});

test("ファイルごとのコピーは、元のファイルと同じ", () => {
  for (const { from, to } of FILE_COPIES) {
    const original = read(from);
    for (const file of to) assert.equal(read(file), original, `${file} が ${from} と違う。元を直したら、コピー先も同じに直す`);
  }
});

test("元と同じ定義を持つスクリプトは、すべてコピーの一覧にある", () => {
  const listed = new Set(COPIES.flatMap(({ names: n, to }) => n.flatMap((name) => to.map((file) => `${file} ${name}`))));
  const base = read(ORIGINAL);
  for (const from of new Set(COPIES.map((c) => c.from ?? ORIGINAL))) {
    const original = read(from);
    // 1行の const（リポジトリの名前やルートのパス）は、コピーでなくても同じになるので、check_message.mjs のほかでは関数だけを見る。
    const pattern = from === ORIGINAL ? /^(?:const|function) ([\w$]+)/gmu : /^function ([\w$]+)/gmu;
    const names = [...original.matchAll(pattern)].map((m) => m[1]);
    // ファイルごとのコピーは、上のテストで確かめるので除く。
    const whole = new Set(FILE_COPIES.flatMap((c) => [c.from, ...c.to]));
    for (const file of scripts().filter((f) => f !== from && !whole.has(f))) {
      const text = read(file);
      for (const name of names) {
        const def = definition(text, name);
        // check_message.mjs のコピーを、ほかのコピー元（readme_stats.mjs など）のコピーとして数えない。
        if (from !== ORIGINAL && def !== null && def === definition(base, name)) continue;
        if (def !== null && def === definition(original, name)) {
          assert.ok(listed.has(`${file} ${name}`), `${file} の ${name} は ${from} のコピーなので、COPIES に足す`);
        }
      }
    }
  }
});
