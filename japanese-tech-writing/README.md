<!-- skills:readme:begin（scripts/sync-skills.mjs が生成する。このブロックは手で編集しない） -->
# japanese-tech-writing

> 日本語の技術文書・書籍原稿の文章規範。段落と論証の構成（パラグラフライティング）、論証の厳密さ（ツッコミどころの除去）、読み手の負荷の管理、視点と語り、演出の抑制、LLM っぽい空句の禁止、翻訳調の比喩と擬人化の禁止（「運ぶ」「効く」「開かれた問い」など）、冗長の排除を定める。日本語で技術書の章、草稿、記事、解説文を書くとき、または推敲・リライトするときに使用する。

必要なもの：空白の検査と修正（scripts/fix_spacing.mjs）にはNode.js 18以降が必要

## インストール

### Claude Code（プラグイン）

```text
/plugin marketplace add ngram/skills
/plugin install japanese-tech-writing@ngram-skills
```

`/plugin`のコマンドを使えるのは、Claude CodeのCLI（ターミナルの`claude`）である。Claude DesktopとVS Code拡張では、ターミナルで次を実行する。Claude Desktopで`/plugin`を入力すると、設定の「Plugins」の画面が開く。ターミナルで入れたプラグインは、VS Code拡張でも読み込まれる。

```bash
claude plugin marketplace add ngram/skills
claude plugin install japanese-tech-writing@ngram-skills
```

導入後は`/japanese-tech-writing:japanese-tech-writing`で呼び出せる。

すべてのSkillを1つにまとめたプラグイン`ngram`（`ngram@ngram-skills`）で入れると、`/ngram:japanese-tech-writing`で呼び出せる。Skillごとのプラグインと`ngram`は、どちらか一方だけを入れる（ルートのREADMEの「すべてのSkillをまとめて入れる」）。

### claude.ai（Cowork・クラウドセッション）

[最新のリリース](https://github.com/ngram/skills/releases/latest)に添付した`japanese-tech-writing.skill`を、claude.aiに入れる。最新版は次のURLで取得できる。

```text
https://github.com/ngram/skills/releases/latest/download/japanese-tech-writing.skill
```

入れ方は次の2つ。

- Claudeのセッションで、Claudeにこの`.skill`をファイルとして渡してもらい、ファイルのカードの「Save skill」を押す
- claude.aiのCustomize > Skillsで「+」→「Create skill」→「Upload a skill」の順に進んでアップロードする。`.skill`を選べないときは、拡張子を`.zip`に変える（中身はZIP）

claude.aiに入れたSkillは、Coworkとクラウドセッション、claude.aiにログインした手元のClaude Codeにも同期される。更新するときは、新しい版の`.skill`を同じ方法で入れ直す。

### GitHub CLI（gh skill、gh 2.90以降）

```bash
gh skill install ngram/skills japanese-tech-writing --agent claude-code --scope user
```

`--agent`を変えると、GitHub Copilot（`github-copilot`）、Codex（`codex`）、Cursor（`cursor`）などに入る。

### APM

```bash
apm install -g ngram/skills/japanese-tech-writing
```

プロジェクトに入れるときは`-g`を外す。`apm.yml`に書くときは次のとおり。

```yaml
dependencies:
  apm:
    - ngram/skills/japanese-tech-writing
```

### skills CLI（npx skills）

```bash
npx skills add ngram/skills --skill japanese-tech-writing
```

### フォルダを直接コピーする

```bash
npx degit ngram/skills/japanese-tech-writing ~/.claude/skills/japanese-tech-writing
```

Skillの内容は[SKILL.md](./SKILL.md)にある。
<!-- skills:readme:end -->

## 出典

- 作者：keiichiro shikano
- 取り込み元：<https://gist.github.com/fd287c3133457c4fd8f5601d34aa817d>（コミット`8f2d576`）
- ライセンス：Unlicense（<https://gist.github.com/k16shikano/67625f2a7d96e3bbdfae8d571a936063>）。作者がこのgistに置いた本文の、[LICENSE.txt](./LICENSE.txt)へのそのままの収録

`SKILL.md`は、取り込み元の内容に次の部分を足したものである。取り込み元の行は、frontmatterの`license`を除いて変えていない（改行をLFにそろえた以外）。`license`は、取り込み元の部分と足した部分のライセンスを示すように書き換えた。

- 末尾の「日本語と英数字の間の空白」の節と、その節が使う`scripts/fix_spacing.mjs`。`git-commit`のSkillが行っている、日本語と英数字の間の空白の除去と検査の移植
- 末尾の「見出しと用語の逐語訳」と「手順の書き方」の節。英語の用語を語ごとに訳した見出しと、必須と任意が混ざった手順を避けるための規範で、取り込み元の「見出しの付け方」と、術語・訳語の規則を補うもの
- 末尾の「表のセルの書き方」の節。表のセルを、末尾に句点の無い体言止めの句でそろえるための規範
- frontmatterの`compatibility`の行

足した部分は、ngram/skillsのほかのSkillと同じく[MIT License](./LICENSE-MIT.txt)とする（Copyright (c) 2026 ngram）。取り込み元の部分はUnlicenseのままである。取り込み元の部分の変更は、取り込み元に提案する。
