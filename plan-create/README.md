<!-- skills:readme:begin（scripts/sync-skills.mjs が生成する。このブロックは手で編集しない） -->
# plan-create

> 実装の前の計画（Plan）の作成と、plan/YYYYMMDD_機能名.mdへの保存。節は目次、問題と対応方針、実装範囲、外部との入出力、実現すること・しないこと、技術選定・前提、変更前後の構成（ASCIIの図）、実装ステップ、変更するファイル、エラーハンドリング・エッジケース、テスト方針、懸念事項、実装時に決める事項、未確定事項・要確認。書く前に前提をコードや実行で確かめ、書いたあとは「実装して」と言われるまで実装しない。/plan-reviewでそのままレビューできる形にする。Claude Codeのplan mode（会話の中で計画を承認する機能）とは別で、計画をファイルに残すためのもの。「実装計画を作成して」「実装計画をしてください」「Planを書いて」「設計してから実装して」と頼まれたときに使用する。

必要なもの：Markdownの形の確認（scripts/check_markdown.mjs）にはNode.js 18以降が必要。無ければ確認を省略

## インストール

### Claude Code（プラグイン）

```text
/plugin marketplace add ngram/skills
/plugin install plan-create@ngram-skills
```

`/plugin`のコマンドを使えるのは、Claude CodeのCLI（ターミナルの`claude`）である。Claude DesktopとVS Code拡張では、ターミナルで次を実行する。Claude Desktopで`/plugin`を入力すると、設定の「Plugins」の画面が開く。ターミナルで入れたプラグインは、VS Code拡張でも読み込まれる。

```bash
claude plugin marketplace add ngram/skills
claude plugin install plan-create@ngram-skills
```

導入後は`/plan-create:plan-create`で呼び出せる。

すべてのSkillを1つにまとめたプラグイン`ngram`（`ngram@ngram-skills`）で入れると、`/ngram:plan-create`で呼び出せる。Skillごとのプラグインと`ngram`は、どちらか一方だけを入れる（ルートのREADMEの「すべてのSkillをまとめて入れる」）。

### claude.ai（Cowork・クラウドセッション）

[最新のリリース](https://github.com/ngram/skills/releases/latest)に添付した`plan-create.skill`を、claude.aiに入れる。最新版は次のURLで取得できる。

```text
https://github.com/ngram/skills/releases/latest/download/plan-create.skill
```

入れ方は次の2つ。

- Claudeのセッションで、Claudeにこの`.skill`をファイルとして渡してもらい、ファイルのカードの「Save skill」を押す
- claude.aiのCustomize > Skillsで「+」→「Create skill」→「Upload a skill」の順に進んでアップロードする。`.skill`を選べないときは、拡張子を`.zip`に変える（中身はZIP）

claude.aiに入れたSkillは、Coworkとクラウドセッション、claude.aiにログインした手元のClaude Codeにも同期される。更新するときは、新しい版の`.skill`を同じ方法で入れ直す。

### GitHub CLI（gh skill、gh 2.90以降）

```bash
gh skill install ngram/skills plan-create --agent claude-code --scope user
```

`--agent`を変えると、GitHub Copilot（`github-copilot`）、Codex（`codex`）、Cursor（`cursor`）などに入る。

### APM

```bash
apm install -g ngram/skills/plan-create
```

プロジェクトに入れるときは`-g`を外す。`apm.yml`に書くときは次のとおり。

```yaml
dependencies:
  apm:
    - ngram/skills/plan-create
```

### skills CLI（npx skills）

```bash
npx skills add ngram/skills --skill plan-create
```

### フォルダを直接コピーする

```bash
npx degit ngram/skills/plan-create ~/.claude/skills/plan-create
```

Skillの内容は[SKILL.md](./SKILL.md)にある。
<!-- skills:readme:end -->
