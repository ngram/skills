// ほかの Skill のスクリプトを探す。check_draft.mjs と check_staged.mjs が使う。
// Skill は別々に配布されるので、ほかの Skill が入っていることも、置き場所も前提にしない。
//
// このスクリプトのある git-commit の Skill のディレクトリから見て、次の場所を上から順に探す。
//   1. <親>/<name>                          プラグイン ngram、~/.claude/skills/、リポジトリ
//   2. <親>/<name>[~gN]/skills/<name>       claude.ai からの同期（git-commit も同じ形で置かれているとき）
//   3. <親>/<name>/<バージョン>             Skill ごとのプラグイン（git-commit も同じ形で置かれているとき）
// SKILL.md の frontmatter の name が一致するディレクトリだけを採る。同じ形で複数見つかったら、scripts/ の更新日時が新しいものを採る。

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SELF_NAME = "git-commit";
const SELF_DIR = dirname(dirname(fileURLToPath(import.meta.url)));

// 引数で渡された場所が使えないときのエラー。
export class SkillPathError extends Error {}

function skillName(dir) {
  try {
    const text = readFileSync(join(dir, "SKILL.md"), "utf8").replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n");
    const frontmatter = text.match(/^---\n([\s\S]*?)\n---(?:\n|$)/u)?.[1] ?? "";
    return frontmatter.match(/^name:\s*["']?([^"'\s]+)["']?\s*$/mu)?.[1] ?? null;
  } catch {
    return null;
  }
}

function subdirectories(dir) {
  try {
    return readdirSync(dir).map((name) => join(dir, name));
  } catch {
    return [];
  }
}

const withoutGeneration = (name) => name.replace(/~g\d+$/u, "");

function updatedAt(dir) {
  try {
    return statSync(join(dir, "scripts")).mtimeMs;
  } catch {
    return 0;
  }
}

function findSkill(name) {
  const parent = dirname(SELF_DIR);
  const grandparent = dirname(parent);
  const layouts = [[join(parent, name)]];
  if (basename(parent) === "skills" && withoutGeneration(basename(grandparent)) === SELF_NAME) {
    layouts.push(subdirectories(dirname(grandparent))
      .filter((d) => withoutGeneration(basename(d)) === name)
      .map((d) => join(d, "skills", name)));
  }
  if (basename(parent) === SELF_NAME) layouts.push(subdirectories(join(grandparent, name)));
  for (const candidates of layouts) {
    const found = candidates.filter((d) => skillName(d) === name).sort((a, b) => updatedAt(b) - updatedAt(a));
    if (found.length) return found[0];
  }
  return null;
}

// Skill のスクリプトの場所を返す。given は、引数で渡された Skill のディレクトリで、探す処理より優先する。
// 見つからなければ { skipped: 理由 } を返す。
export function findScript(name, file, given = null) {
  if (given !== null) {
    const script = join(resolve(given), "scripts", file);
    if (!existsSync(script)) throw new SkillPathError(`渡されたディレクトリに scripts/${file} が無い: ${given}`);
    return { script };
  }
  const dir = findSkill(name);
  if (!dir) return { skipped: `${name} の Skill が見つからない` };
  const script = join(dir, "scripts", file);
  return existsSync(script) ? { script } : { skipped: `${name} の Skill に scripts/${file} が無い` };
}
