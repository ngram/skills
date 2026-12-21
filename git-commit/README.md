<!-- skills:readme:begin（scripts/sync-skills.mjs が生成する。このブロックは手で編集しない） -->
# git-commit

> Gitのステージング、日本語のコミットメッセージ案とプルリクエストのタイトル・本文の作成、コミットの手順と書式。1行目はConventional Commitsの型と体言止めの内容、本文は「問題・対応・テスト・影響」の節に分けた箇条書き（変更や作業は体言止め、事実や状態は常体の用言止め）、問題が複数あればA・B…のラベルで問題と対応の小見出しを結び付け、1行目は表示幅72桁以内で本文は折り返さない。プルリクエストのタイトルと本文も同じ書式で書く。リポジトリにcommit.template（.gitmessage）やプルリクエストのテンプレートがあれば、書式はそちらを優先する。spell-checkのSkillが入っていれば、ステージしたファイルと案の英単語の綴りを確かめ、コメントと文書の誤字を直す。案はjapanese-tech-writingの規範とtextlint、同梱のスクリプトで点検し、ユーザーが「コミットして」と言うまでコミットしない。ステージしてほしい、コミットメッセージ案を出してほしい、コミットしてほしい、プルリクエストの本文を書いてほしいと頼まれたときと、プルリクエストを作るときに使用する。

必要なもの：gitとNode.js 18以降が必要。スペルの確認にはspell-checkのSkillが必要で、無ければその確認だけを省略。秘密情報の検査にはrepo-privacy-auditのSkillが必要で、無ければその検査だけを省略

## インストール

### Claude Code（プラグイン）

```text
/plugin marketplace add ngram/skills
/plugin install git-commit@ngram-skills
```

`/plugin`のコマンドを使えるのは、Claude CodeのCLI（ターミナルの`claude`）である。Claude DesktopとVS Code拡張では、ターミナルで次を実行する。Claude Desktopで`/plugin`を入力すると、設定の「Plugins」の画面が開く。ターミナルで入れたプラグインは、VS Code拡張でも読み込まれる。

```bash
claude plugin marketplace add ngram/skills
claude plugin install git-commit@ngram-skills
```

導入後は`/git-commit:git-commit`で呼び出せる。

すべてのSkillを1つにまとめたプラグイン`ngram`（`ngram@ngram-skills`）で入れると、`/ngram:git-commit`で呼び出せる。Skillごとのプラグインと`ngram`は、どちらか一方だけを入れる（ルートのREADMEの「すべてのSkillをまとめて入れる」）。

### claude.ai（Cowork・クラウドセッション）

[最新のリリース](https://github.com/ngram/skills/releases/latest)に添付した`git-commit.skill`を、claude.aiに入れる。最新版は次のURLで取得できる。

```text
https://github.com/ngram/skills/releases/latest/download/git-commit.skill
```

入れ方は次の2つ。

- Claudeのセッションで、Claudeにこの`.skill`をファイルとして渡してもらい、ファイルのカードの「Save skill」を押す
- claude.aiのCustomize > Skillsで「+」→「Create skill」→「Upload a skill」の順に進んでアップロードする。`.skill`を選べないときは、拡張子を`.zip`に変える（中身はZIP）

claude.aiに入れたSkillは、Coworkとクラウドセッション、claude.aiにログインした手元のClaude Codeにも同期される。更新するときは、新しい版の`.skill`を同じ方法で入れ直す。

### GitHub CLI（gh skill、gh 2.90以降）

```bash
gh skill install ngram/skills git-commit --agent claude-code --scope user
```

`--agent`を変えると、GitHub Copilot（`github-copilot`）、Codex（`codex`）、Cursor（`cursor`）などに入る。

### APM

```bash
apm install -g ngram/skills/git-commit
```

プロジェクトに入れるときは`-g`を外す。`apm.yml`に書くときは次のとおり。

```yaml
dependencies:
  apm:
    - ngram/skills/git-commit
```

### skills CLI（npx skills）

```bash
npx skills add ngram/skills --skill git-commit
```

### フォルダを直接コピーする

```bash
npx degit ngram/skills/git-commit ~/.claude/skills/git-commit
```

Skillの内容は[SKILL.md](./SKILL.md)にある。
<!-- skills:readme:end -->
