<!-- skills:readme:begin（scripts/sync-skills.mjs が生成する。このブロックは手で編集しない） -->
# plan-review

> Codex、Claude、Copilotによる、plan/配下のPlanファイルのレビュー。レビューする側は引数か環境変数で選び、既定ではcodexにログイン済みならCodex、そうでなければClaude（claude -p）を使う。Codexが使えなければ、同じ回のままClaudeに切り替え、その日はClaudeを選ぶ。履歴をplan/.reviews/に残し、差分を表示する。Planの「外部との入出力」と「実現すること・しないこと」を前提に、レビューする側に指摘を重大度で分けさせ、「重大」の指摘が無くなった時点で終える。ユーザーが/plan-reviewと明示的に指示したときだけ使う。

必要なもの：Claude Code（手元とクラウドセッション）向け（引数の置換とdisable-model-invocationを使う）。bashと、codex CLI、claude CLI、copilot CLIのどれかが必要。Markdownの形の確認（scripts/check_markdown.mjs）にはNode.js 18以降を使い、無ければ確認を省略。claude.aiのチャットは対象外

## インストール

### Claude Code（プラグイン）

```text
/plugin marketplace add ngram/skills
/plugin install plan-review@ngram-skills
```

`/plugin`のコマンドを使えるのは、Claude CodeのCLI（ターミナルの`claude`）である。Claude DesktopとVS Code拡張では、ターミナルで次を実行する。Claude Desktopで`/plugin`を入力すると、設定の「Plugins」の画面が開く。ターミナルで入れたプラグインは、VS Code拡張でも読み込まれる。

```bash
claude plugin marketplace add ngram/skills
claude plugin install plan-review@ngram-skills
```

導入後は`/plan-review:plan-review`で呼び出せる。

すべてのSkillを1つにまとめたプラグイン`ngram`（`ngram@ngram-skills`）で入れると、`/ngram:plan-review`で呼び出せる。Skillごとのプラグインと`ngram`は、どちらか一方だけを入れる（ルートのREADMEの「すべてのSkillをまとめて入れる」）。

### claude.ai（Cowork・クラウドセッション）

[最新のリリース](https://github.com/ngram/skills/releases/latest)に添付した`plan-review.skill`を、claude.aiに入れる。最新版は次のURLで取得できる。

```text
https://github.com/ngram/skills/releases/latest/download/plan-review.skill
```

入れ方は次の2つ。

- Claudeのセッションで、Claudeにこの`.skill`をファイルとして渡してもらい、ファイルのカードの「Save skill」を押す
- claude.aiのCustomize > Skillsで「+」→「Create skill」→「Upload a skill」の順に進んでアップロードする。`.skill`を選べないときは、拡張子を`.zip`に変える（中身はZIP）

claude.aiに入れたSkillは、Coworkとクラウドセッション、claude.aiにログインした手元のClaude Codeにも同期される。更新するときは、新しい版の`.skill`を同じ方法で入れ直す。

### GitHub CLI（gh skill、gh 2.90以降）

```bash
gh skill install ngram/skills plan-review --agent claude-code --scope user
```

`--agent`を変えると、GitHub Copilot（`github-copilot`）、Codex（`codex`）、Cursor（`cursor`）などに入る。

### APM

```bash
apm install -g ngram/skills/plan-review
```

プロジェクトに入れるときは`-g`を外す。`apm.yml`に書くときは次のとおり。

```yaml
dependencies:
  apm:
    - ngram/skills/plan-review
```

### skills CLI（npx skills）

```bash
npx skills add ngram/skills --skill plan-review
```

### フォルダを直接コピーする

```bash
npx degit ngram/skills/plan-review ~/.claude/skills/plan-review
```

Skillの内容は[SKILL.md](./SKILL.md)にある。
<!-- skills:readme:end -->

## 使い方

- 手元のClaude Code：`/plan-review`（プラグインとして入れたときは`/plan-review:plan-review`）
- claude.aiに入れたSkill（クラウドセッションと、同期した手元のClaude Code）：`/plan-review:plan-review`（2026-12-16より前の同期では`/anthropic-skills:plan-review`）
- レビューする側の指定：`/plan-review --reviewer claude 20250621_my-feature`。指定しないときは、`codex`にログイン済みならCodex、そうでなければClaude
- Copilotでレビューする：`/plan-review --reviewer copilot`。Copilot CLI（`npm install -g @github/copilot`で入れ、`copilot login`でログイン）とCopilotの契約が要る。1回のレビューでプレミアムリクエストを使い、今の契約ではモデルが自動で選ばれる（`PLAN_REVIEW_COPILOT_MODEL`で指定もできる）。指定しないとき（`auto`）は、Copilotを選ばない。Copilotが使えなければ、同じ回のままClaudeでレビューし直す
- Codexが使えないとき（利用上限、使えないモデル、認証の失敗など）：同じ回のままClaudeでレビューし直す。その日（手元の日付）のうちは、指定しなければCodexを呼ばずにClaudeを選ぶ。`/plan-review --recheck`で、Codexを確かめ直す。Codexの実行ログは`plan/.reviews/<Plan>/rNN_review.codex.log`に残る
- 2回目以降のレビューする側：回ごとに同じ規則で選び直す。`auto`でCodexが失敗すれば、次の回からその日のうちはClaudeになる。`codex`を明示したときは、次の回もCodexを試す

モデルと推論の強さを変える環境変数は、[SKILL.md](./SKILL.md)の「レビューする側とモデルの選び方」にある。

## クラウドセッションでCodexを使う

クラウドセッションには`codex`が入っていない。Codexでレビューさせるときは、環境の設定（セッションのタイトルバーの環境のメニューから「Edit」）で、次の3つを行う。設定は、新しく始めるセッションから効く。

1. 環境変数への、OpenAIのAPIキーの`OPENAI_API_KEY`としての追加
2. Network accessの「Allowed domains」への、`api.openai.com`の追加
3. Setup scriptへの、次のコマンドの追加

```bash
npm install -g @openai/codex
printenv OPENAI_API_KEY | codex login --with-api-key
```

APIキーは、Network secretsではなく環境変数に入れる。Network secretsのキーが、送信のときにプロキシが差し込む方式だと、Setup scriptの`printenv`では読めず、`codex login`が失敗する（確かめていない）。

設定しないときは、Claudeでレビューする。

## WindowsでCodexがリポジトリを読めないとき

Codexのサンドボックスを`elevated`（`~/.codex/config.toml`の`[windows] sandbox = "elevated"`）にしていると、Codexがコマンドを1つも起動できず、リポジトリを読めないことがある。
このときCodexは終了コード0で、Planの記述だけに基づく応答を返す。
Codexのデスクトップアプリが動いていて、サンドボックスの準備（setup refresh）で検証するファイルを開いていることが原因と見ている（デスクトップアプリを止めて確かめてはいない）。

- `plan-review`は、Windowsでは既定でサンドボックスを`unelevated`（`-c windows.sandbox="unelevated"`）にしてCodexを呼ぶ。`-s read-only`による書き込みの禁止は保たれる
- `config.toml`の設定に従わせるときは、環境変数`PLAN_REVIEW_CODEX_WINDOWS_SANDBOX`を`config`にする。`elevated`などのほかの値を書くと、その値を渡す
- 実行ログにコマンドを起動できなかった跡（`exec_command failed`か`Failed to create unified exec process`の行）があると、Codexの応答を採らず、同じ回のままClaudeでレビューし直す。Codexの実行ログは`rNN_review.codex.log`に残る。`claude`が無ければ、`UNVERIFIED`としてユーザーに確かめる
- 原因は`~/.codex/.sandbox/sandbox.<日付>.log`で確かめられる。`setup refresh had errors`の行の前に、準備に失敗したファイルと理由（「別のプロセスが使用中」など）が出る
- `elevated`のまま使うときは、Codexのデスクトップアプリを終了してから試す（確かめていない）

`config.toml`の`[windows] sandbox`はCodex全体の設定なので、`plan-review`以外でCodexを使うときにも同じことが起きる。

`unelevated`は、`elevated`より隔離が弱い。レビューの動作には影響しないが、隔離を強くしたいときは、`PLAN_REVIEW_CODEX_WINDOWS_SANDBOX`を`config`か`elevated`にする。

- ネットワーク：`elevated`はファイアウォールの規則で遮断する。`unelevated`は環境の側の対策（プロキシの環境変数の差し替えなど）だけで遮断するので、プロキシの設定を無視するプログラムは通信できるおそれがある
- 読める範囲：`elevated`は専用のアカウントで動き、権限を与えた場所だけを読む。`unelevated`は利用者本人の権限で読むので、リポジトリの外のファイル（`~/.ssh`など）も読める
- 書き込み：`unelevated`でも`-s read-only`の書き込みの禁止は保たれる。ただし、Everyoneに書き込みを許したフォルダには書けてしまう
- リポジトリやPlanの中の文にレビューする側が誘導されると、リポジトリの外の秘密情報を読み、外に送るおそれがある。`elevated`なら、外に送る段階をファイアウォールで止められる

ネットワークの遮断と書き込みの例外は、[Codexの文書](https://developers.openai.com/codex/windows)と第三者の解説によるもので、確かめていない。
