#!/usr/bin/env bash
# /plan-review の手順のうち、毎回同じ動作をする部分。SKILL.md から、プロジェクトのルートで呼び出す。
#
#   plan_review.sh prepare "<利用者の引数>"             レビューする側とPlanを選び、必須の節を確かめる
#   plan_review.sh run <Plan> [--reviewer <値>]        新しい回を作り、レビューさせ、判定と次の行動を示す
#   plan_review.sh verdict <Plan> [--reviewer <値>]    最後の回の判定と次の行動を示し直す
#   plan_review.sh finish <Plan>                       差分と完了を示し、エディタで開く
#
# 終了コード：0は次の行動を示せたとき（レビューの失敗も含む）、1は中断したとき、2は呼び出し方の誤り。
# macOSのbash 3.2でも動く構文だけを使う。空の配列の展開がbash 3.2ではエラーになるので、set -uは使わない。

usage() {
  sed -n '4,7s/^# *//p' "$0" >&2
  exit 2
}

# 表示するコマンドの引数を、シェルで展開されないように単一引用符で囲む。
quote() {
  local s=$1 q="'\\''"
  printf "'%s'" "${s//\'/$q}"
}

# 次に実行するコマンドを示す。利用者が明示したレビューする側は、次の回にも引き継ぐ。
show_command() {
  printf 'bash %s %s %s' "$(quote "$0")" "$1" "$(quote "$PLAN_FILE")"
  if [ "$1" != "finish" ] && [ -n "$REVIEWER_ARG" ]; then
    printf ' --reviewer %s' "$REVIEWER_ARG"
  fi
  printf '\n'
}

require_plan_dir() {
  if [ ! -d "plan" ]; then
    echo "エラー: plan/ディレクトリが見つかりません。プロジェクトのルートで実行しているかを確かめてください。"
    exit 1
  fi
}

reviewer_value_error() {
  echo "エラー: --reviewerの後に、codex、claude、copilot、autoのどれかを書いてください。"
  exit 1
}

# レビューする側の値（1つ目の引数）が使えるかを確かめる。2つ目の引数は、値の出どころ。
check_reviewer() {
  case "$1" in
    codex|claude|copilot|auto) ;;
    *)
      echo "エラー: レビューする側「$1」（$2）は使えません。codex、claude、copilot、autoのどれかにしてください。"
      exit 1 ;;
  esac
}

# Planの指定（先頭のplan/と末尾の.mdは省略できる）から、PLAN_FILEとREVIEW_DIRを決める。
set_plan() {
  local name=${1#./}
  name=${name#plan/}
  name=${name%.md}
  PLAN_FILE="plan/${name}.md"
  if [ ! -f "$PLAN_FILE" ]; then
    echo "エラー: Planが見つかりません: ${PLAN_FILE}"
    exit 1
  fi
  REVIEW_DIR="plan/.reviews/$(basename "$PLAN_FILE" .md)"
}

# レビューする側（REVIEWER）と、選んだ理由（HOW）を決める。順は、引数（REVIEWER_ARG）、環境変数、auto。
select_reviewer() {
  if [ -n "$REVIEWER_ARG" ]; then
    REVIEWER="$REVIEWER_ARG"; HOW="引数"
  elif [ -n "${PLAN_REVIEW_REVIEWER:-}" ]; then
    REVIEWER="$PLAN_REVIEW_REVIEWER"; HOW="環境変数PLAN_REVIEW_REVIEWER"
  else
    REVIEWER="auto"; HOW="既定"
  fi
  check_reviewer "$REVIEWER" "$HOW"

  CODEX_DOWN=""
  if [ -f "$CACHE_FILE" ]; then
    IFS=$'\t' read -r CACHED_DATE CACHED_REASON < "$CACHE_FILE" || true
    if [ "${CACHED_DATE:-}" = "$(date +%F)" ]; then
      CODEX_DOWN="${CACHED_REASON:-理由の記録なし}"
    fi
  fi

  # autoはCopilotを選ばない。今の契約ではモデルが自動で選ばれ、レビューの質と費用を予測しにくいため。
  if [ "$REVIEWER" = "auto" ]; then
    if ! command -v codex >/dev/null 2>&1; then
      REVIEWER="claude"; HOW="${HOW}のauto（codexが無い）"
    elif [ -n "$CODEX_DOWN" ]; then
      REVIEWER="claude"; HOW="${HOW}のauto（今日はcodexが使えなかった: ${CODEX_DOWN}。確かめ直すときは--recheckを付ける）"
    elif ! codex login status >/dev/null 2>&1; then
      REVIEWER="claude"; HOW="${HOW}のauto（codexにログインしていない）"
    else
      REVIEWER="codex"; HOW="${HOW}のauto（codexにログイン済み）"
    fi
  fi

  if ! command -v "$REVIEWER" >/dev/null 2>&1; then
    echo "エラー: ${REVIEWER}コマンドが見つかりません（${HOW}で選びました）。"
    exit 1
  fi
  # 明示してCodexを選んだときは、ログインの確かめに失敗しても中断しない。
  # 環境変数のAPIキーだけで使っているときなど、codex login statusが失敗してもcodex execは動くことがあるため。
  if [ "$REVIEWER" = "codex" ] && ! codex login status >/dev/null 2>&1; then
    echo "注意: codex login statusが失敗しました。ログインしていなければ、レビューの実行でcodexが失敗し、Claudeでレビューし直します（${HOW}で選びました）。"
  fi
  # 明示してCodexを選んだときは、今日の使えなかった記録があってもCodexを試す。失敗すれば、レビューの実行でClaudeに切り替える。
  if [ "$REVIEWER" = "codex" ] && [ -n "$CODEX_DOWN" ]; then
    echo "注意: 今日はcodexが使えなかった記録があります（${CODEX_DOWN}）。明示して選んだので試し、失敗すればClaudeでレビューし直します。"
  fi
  # Codexは、gitのリポジトリの外では「Not inside a trusted directory」と示して止まる。
  # 作ったばかりで、まだgit initしていないフォルダでもレビューできるよう、リポジトリでなければ作る。
  if [ "$REVIEWER" = "codex" ] && ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    if command -v git >/dev/null 2>&1; then
      echo "注意: このフォルダはgitのリポジトリではないので、git init -b mainで作ります（Codexはリポジトリの外では動かないため）。"
      if ! git init -b main; then
        echo "エラー: git init -b mainに失敗しました。"
        exit 1
      fi
    else
      echo "注意: gitが見つかりません。Codexはgitのリポジトリの外では動かないので、レビューの実行で失敗します。gitを入れるか、--reviewer claudeを付けてください。"
    fi
  fi

  # 前のバージョンの環境変数は読まない。設定されていれば、新しい名前を示す。
  for OLD in PLAN_REVIEW_MODEL PLAN_REVIEW_EFFORT; do
    if [ -n "${!OLD:-}" ]; then
      echo "注意: ${OLD}は読みません。PLAN_REVIEW_CODEX_${OLD#PLAN_REVIEW_}かPLAN_REVIEW_CLAUDE_${OLD#PLAN_REVIEW_}を使ってください。"
    fi
  done

  echo "レビューする側: ${REVIEWER}（${HOW}）"
}

# 無い節の名前をMISSINGに並べる。前のバージョンの「保証の水準」の節があれば、2つの節があるものとして扱う。
check_sections() {
  local H
  MISSING=""
  # 必須の節を確かめる
  for H in "外部との入出力" "実現すること・しないこと"; do
    if ! grep -q "^## ${H}" "$PLAN_FILE"; then
      MISSING="${MISSING:+${MISSING}、}「${H}」"
    fi
  done
  if grep -q "^## 保証の水準" "$PLAN_FILE"; then
    MISSING=""
  fi
}

# 最も大きい回の番号をLASTに入れる。1つも無ければ0。数ではなく番号で決めるのは、途中の回が消されていても、
# 既にある回と重ならないようにするため。
find_last_round() {
  local F N
  LAST=0
  for F in "$REVIEW_DIR"/r[0-9][0-9]_*; do
    [ -e "$F" ] || continue
    N=$(basename "$F")
    N=${N#r}
    N=$((10#${N%%_*}))
    if [ "$N" -gt "$LAST" ]; then LAST=$N; fi
  done
}

# 回の番号（2桁）をROUNDに入れ、その回のファイルのパスを決める。
set_round() {
  ROUND=$(printf "%02d" "$1")
  BEFORE="${REVIEW_DIR}/r${ROUND}_before.md"
  REVIEW_OUT="${REVIEW_DIR}/r${ROUND}_review.md"
  REVIEW_LOG="${REVIEW_DIR}/r${ROUND}_review.log"
}

set_last_round() {
  find_last_round
  if [ "$LAST" -eq 0 ]; then
    echo "エラー: レビューの履歴がありません: ${REVIEW_DIR}"
    exit 1
  fi
  set_round "$LAST"
}

# 回の応答のパスを出力する。応答の無い回なら1を返す。前のバージョンで作った履歴のrNN_codex.mdも応答として扱う。
response_of() {
  local P F
  P=$(printf "%02d" "$1")
  for F in "${REVIEW_DIR}/r${P}_review.md" "${REVIEW_DIR}/r${P}_codex.md"; do
    if [ -f "$F" ]; then
      printf '%s\n' "$F"
      return 0
    fi
  done
  return 1
}

# 今回より前で、応答のあった直前の回の番号をPREVに入れる（失敗した回は飛ばす）。無ければ0。
find_previous_round() {
  PREV=$((10#$ROUND - 1))
  while [ "$PREV" -ge 1 ] && ! response_of "$PREV" >/dev/null; do
    PREV=$((PREV - 1))
  done
}

# レビューする側に渡すプロンプトを出力する。
# 区切りを'EOF'と引用符で囲み、文面の$やバッククォートを展開させない。
print_prompt() {
cat <<'EOF'
あなたはソフトウェア設計のレビュアーです。
以下のPlanを読み、技術的な問題点・曖昧さ・抜け漏れを指摘してください。
リポジトリのファイルは読めますが、変更はできません。Planの記述は、必要に応じてリポジトリと照らし合わせてください。

【最初に読むこと】
Planの「外部との入出力」の節に、この計画が読み書きする外部のものが書いてあります。
「実現すること・しないこと」の節に、この計画が実現することと実現しないことが書いてあります。
指摘は、この2つの節を前提にしてください。
- 同時に使う人やLLMについての記述が無ければ、1人が1つのセッションで使うものとして扱ってください
- 「実現しないこと」に挙げたことを実現するよう求める指摘はしないでください
- 「懸念事項」の「あえて扱わないこと」に挙げたことを、この計画で扱うよう求める指摘はしないでください
- 実現することそのものが、Planの目的に照らして足りないと考える場合は、仕組みを足す指摘ではなく、
  「実現することの見直し」として1件にまとめて指摘してください
- 前の版の形式のPlanでは、この2つの節の代わりに「保証の水準」の節があります。
  「外部との接続」は「読み書きするもの」、「守るもの」は「実現すること」、「守らないもの」は「実現しないこと」と読み替えてください

【レビュー観点】
- 問題と対応方針が明確か
- 「実現すること」が、Planの設計で実際に実現されるか
- 技術的に実現できるか
- 依存関係・順序関係に矛盾がないか
- 「変更前後の構成」の図が、実装ステップと変更するファイルに合っているか
- 設計が、実現することに対して過剰でないか（不要な仕組み・複雑さ）

【指摘の分類】
各指摘の先頭に、重大度と種類を付けてください。
- 重大度
  - 重大：このままでは「実現すること」が実現できない、または実装できない
  - 中：実現できるが、誤解や手戻りを招きやすい
  - 軽微：実装時に決めれば足りる細部
- 種類
  - 誤り：Planの記述が事実や他の記述と矛盾する
  - 欠落：「実現すること」を実現するのに必要な決定が無い
  - 過剰：実現することに対して不要な仕組みや複雑さがある（削る提案）
  - 実装詳細：Planで決めなくても、実装とテストで決められる

【出力の上限】
- 「重大」と「中」の指摘は、合わせて10件までにしてください。超える場合は重要なものから選んでください
- 「軽微」と「実装詳細」の指摘は、1行ずつの一覧にまとめてください
EOF

if [ -f "$PREV_OUT" ]; then
cat <<'EOF'

【前回のレビューとの関係】
前回のレビュー結果を添付します。次の順で書いてください。
1. 前回の「重大」と「中」の指摘のうち、解消していないもの
2. 前回からの修正で足した仕組みが、本当に必要か（「過剰」に当たらないか）
3. 新しい指摘。ただし、前回の修正で足した仕組みの細部への指摘は、
   それが「実現すること」を損なう場合に限ってください

【前回のレビュー結果】
EOF
cat "$PREV_OUT"
fi

cat <<'EOF'

【Planの内容】
EOF
cat "$PLAN_FILE"

cat <<'EOF'

【出力形式】
指摘を番号付きリストで書いてください。最後の行は次のいずれかにしてください。
VERDICT: APPROVED   （「重大」の指摘が無い）
VERDICT: REVISE     （「重大」の指摘がある）
VERDICT: UNVERIFIED （ツールのエラーで、リポジトリのファイルを読めなかった。指摘の重大度によらず、こちらにする）
EOF
}

# モデルと推論の強さは、レビューする側ごとの環境変数で指定する。
# 既定は、Codexがgpt-6.1-solとhigh、Claudeがopusとhigh。Copilotは、指定しなければ渡さず、Copilotの自動の選択に任せる
# （今の契約では、モデルを名前で選べないため）。
# Codex CLIの既定に任せると、CLIが古ければ古いモデルになり、推論の強さもgpt-6.1-solの既定のlowになるので、明示して渡す。
set_review_args() {
  if [ "$REVIEWER" = "codex" ]; then
    MODEL="${PLAN_REVIEW_CODEX_MODEL:-gpt-6.1-sol}"
    EFFORT="${PLAN_REVIEW_CODEX_EFFORT:-high}"
    REVIEW_ARGS=(exec -s read-only -m "$MODEL" -c "model_reasoning_effort=$EFFORT")
    # Windowsでは、サンドボックスの方式をunelevated（制限付きトークン）にする。elevated（サンドボックス用のユーザー）は、
    # コマンドを起動する前の準備（setup refresh）が、Codexのデスクトップアプリが開いているファイルで失敗することがあり、
    # そのときCodexはリポジトリを読めないまま応答を返す。-s read-onlyの書き込みの禁止は、unelevatedでも保たれる。
    # PLAN_REVIEW_CODEX_WINDOWS_SANDBOXをconfigにすると、~/.codex/config.tomlの設定に従う。
    case "${OS:-}:$(uname -s 2>/dev/null)" in
      Windows_NT:*|*:MINGW*|*:MSYS*|*:CYGWIN*)
        SANDBOX="${PLAN_REVIEW_CODEX_WINDOWS_SANDBOX:-unelevated}"
        if [ "$SANDBOX" != "config" ]; then
          REVIEW_ARGS+=(-c "windows.sandbox=\"$SANDBOX\"")
        fi ;;
    esac
  elif [ "$REVIEWER" = "copilot" ]; then
    MODEL="${PLAN_REVIEW_COPILOT_MODEL:-}"
    EFFORT="${PLAN_REVIEW_COPILOT_EFFORT:-}"
    # Copilot CLIは、-pと標準入力を一緒に使うと、標準入力をプロンプトとして読まない。そのため、プロンプトを
    # リポジトリの中のファイルに書き、そのパスを-pで渡して読ませる。リポジトリの中に置くのは、--disallow-temp-dirで
    # 一時ディレクトリを読ませなくても読めるようにするため。
    # ツールは読むもの（view、grep、glob）だけにし、シェルと書き込みは--deny-toolで禁止する（禁止はどの許可より優先される）。
    # --no-custom-instructionsは、リポジトリのAGENTS.mdなどを読み込ませない。--disable-builtin-mcpsは、GitHubのMCPサーバーを
    # 読み込ませない。--no-auto-updateは、レビューの途中でCLIの更新をダウンロードさせない。
    REVIEW_ARGS=(-p "次のファイルを読み、その指示に従ってください: ${PROMPT_COPY}" -C "$PWD" -s
      --no-custom-instructions --no-auto-update --disallow-temp-dir --disable-builtin-mcps
      --available-tools view grep glob --deny-tool shell --deny-tool write
      --usage-output-file "$USAGE_FILE")
    if [ -n "$MODEL" ]; then REVIEW_ARGS+=(--model "$MODEL"); fi
    if [ -n "$EFFORT" ]; then REVIEW_ARGS+=(--reasoning-effort "$EFFORT"); fi
  else
    MODEL="${PLAN_REVIEW_CLAUDE_MODEL:-opus}"
    EFFORT="${PLAN_REVIEW_CLAUDE_EFFORT:-high}"
    # ツールは読むものだけを渡す。--restrictedは、利用者とプロジェクトの設定ファイル（hooksや許可の設定）を読まず、
    # ファイルのツールを作業ディレクトリの中に限る。--strict-mcp-configは、MCPサーバーを読み込まない。
    REVIEW_ARGS=(-p --model "$MODEL" --effort "$EFFORT" --tools "Read,Grep,Glob" --restricted --strict-mcp-config --no-session-persistence)
  fi
}

# レビューする側（REVIEWER）に1回レビューさせる。結果は、REVIEW_STATUS（終了コード）、REVIEW_OUT（成功したときだけ作る）、
# TOOL_FAILURE（Codexがコマンドを起動できなかった跡）に残る。
run_review() {
  set_review_args

  # 実行ログの先頭に、レビューする側と指定したモデルを書く。Claudeに切り替えたときは、その理由と元の側の実行ログの場所も書く。
  {
    echo "plan-review reviewer: ${REVIEWER}"
    echo "plan-review model: ${MODEL}"
    echo "plan-review effort: ${EFFORT}"
    echo "plan-review args: ${REVIEW_ARGS[*]}"
    if [ -n "$FALLBACK_REASON" ]; then
      echo "plan-review fallback: ${FALLBACK_FROM}が使えなかった（${FALLBACK_REASON}）ので、claudeでレビューし直した。${FALLBACK_FROM}の実行ログ: ${FALLBACK_LOG}"
    fi
    echo "----"
  } > "$REVIEW_LOG"

  # 最後の応答だけを一時ファイルに書き、見出しやエラーの出力はrNN_review.logに書く。
  # 応答は次の回のプロンプトに添付するので、実行ログを混ぜない。
  rm -f "$REVIEW_TMP"
  if [ "$REVIEWER" = "codex" ]; then
    codex "${REVIEW_ARGS[@]}" -o "$REVIEW_TMP" - < "$PROMPT_FILE" >> "$REVIEW_LOG" 2>&1
    REVIEW_STATUS=$?
  elif [ "$REVIEWER" = "copilot" ]; then
    rm -f "$USAGE_FILE"
    cp "$PROMPT_FILE" "$PROMPT_COPY"
    copilot "${REVIEW_ARGS[@]}" > "$REVIEW_TMP" 2>> "$REVIEW_LOG"
    REVIEW_STATUS=$?
    rm -f "$PROMPT_COPY"
  else
    claude "${REVIEW_ARGS[@]}" < "$PROMPT_FILE" > "$REVIEW_TMP" 2>> "$REVIEW_LOG"
    REVIEW_STATUS=$?
  fi

  # 0で終わり、応答が空でなければ、rNN_review.mdにする。そうでなければ、出力をレビュー結果として扱わない。
  # claudeはエラーの文も標準出力に書くので、一時ファイルの中身を実行ログに移して消す。
  # このときrNN_review.mdは作られず、judge関数の判定はUNKNOWNになり、次の回にも添付されない。
  if [ "$REVIEW_STATUS" -eq 0 ] && [ -s "$REVIEW_TMP" ]; then
    mv "$REVIEW_TMP" "$REVIEW_OUT"
  elif [ -f "$REVIEW_TMP" ]; then
    {
      echo "---- 応答（終了コード${REVIEW_STATUS}。0以外で終わったか、応答が空のため、レビュー結果として扱わない）"
      cat "$REVIEW_TMP"
    } >> "$REVIEW_LOG"
    rm -f "$REVIEW_TMP"
  fi

  # Codexがコマンドを起動できなかった跡を探す。このときCodexは、リポジトリを読めないまま0で終わり、応答を返す。
  # 跡が見つかれば、実行ログの末尾に印を書く。judge関数は、この印があれば応答の判定を採らない。
  # Codexはプロンプトも実行ログに書くので、プロンプトと同じ行は除いて探す。Planがエラーの文面を引いていても誤らないように。
  TOOL_FAILURE=""
  if [ "$REVIEWER" = "codex" ]; then
    TOOL_FAILURE=$(tr -d '\r' < "$REVIEW_LOG" | grep -v -x -F -f "$PROMPT_FILE" \
      | grep -m 1 -E '^([0-9][0-9T:.Z+-]* +)?ERROR [^ ]+: error=exec_command failed|^Failed to create unified exec process' || true)
    if [ -n "$TOOL_FAILURE" ]; then
      echo "plan-review tool-failure: ${TOOL_FAILURE}" >> "$REVIEW_LOG"
    fi
  fi
}

# 新しい回でレビューさせる。応答はREVIEW_OUT、実行ログはREVIEW_LOGに残る。
review() {
  # 応答はいったん一時ファイルに書き、成功したときだけrNN_review.mdにする。
  # 途中で止まったときに、途中までの応答がrNN_review.mdとして残り、次の回に添付されないようにするため。
  REVIEW_TMP="${REVIEW_OUT}.tmp"
  # Copilotに読ませるプロンプトのコピーと、Copilotが書く利用量のJSON（Copilotでレビューするときだけ使う）。
  PROMPT_COPY="${REVIEW_DIR}/r${ROUND}_prompt.copilot.md"
  USAGE_FILE="${REVIEW_DIR}/r${ROUND}_usage.copilot.json"

  PREV_OUT=""
  find_previous_round
  if [ "$PREV" -ge 1 ]; then PREV_OUT=$(response_of "$PREV"); fi

  # プロンプトは引数ではなく、一時ファイルを通して標準入力で渡す。
  # 引数で渡すと、長いPlanでWindowsのコマンドラインの長さの上限を超える。
  PROMPT_FILE="$(mktemp)" || exit 1
  trap 'rm -f "$PROMPT_FILE" "$REVIEW_TMP" "$PROMPT_COPY"' EXIT
  print_prompt > "$PROMPT_FILE"

  FALLBACK_REASON=""
  FALLBACK_FROM=""
  FALLBACK_LOG=""
  run_review

  # CodexかCopilotが使えなかったら（0以外で終わった、応答が空、Codexがコマンドを起動できなかった）、同じ回のまま
  # Claudeでレビューし直す。autoでも、明示して選んだときも切り替え、切り替えたことを表示する。
  # 明示したときも、レビューを止めるより、別の側で続けるほうが利用者の目的に合うため。
  # 元の側の実行ログはrNN_review.<codexかcopilot>.logに移して残す。同じ回のrNN_review.logは、Claudeの実行ログになる。
  # Codexのときだけ、今日はCodexが使えないと記録する（autoがCodexを選ばないように）。Copilotはautoで選ばないので記録しない。
  if [ "$REVIEWER" = "codex" ] || [ "$REVIEWER" = "copilot" ]; then
    if [ "$REVIEW_STATUS" -ne 0 ]; then
      FALLBACK_REASON="終了コード${REVIEW_STATUS}"
    elif [ ! -f "$REVIEW_OUT" ]; then
      FALLBACK_REASON="応答が空"
    elif [ -n "$TOOL_FAILURE" ]; then
      FALLBACK_REASON="コマンドを起動できず、リポジトリを読めなかった"
    fi
  fi
  if [ -n "$FALLBACK_REASON" ]; then
    FALLBACK_FROM="$REVIEWER"
    if [ "$REVIEWER" = "codex" ]; then
      LABEL="Codex"
      if mkdir -p "$CACHE_DIR" 2>/dev/null; then
        printf '%s\t%s\n' "$(date +%F)" "$FALLBACK_REASON" > "$CACHE_FILE" 2>/dev/null || true
      fi
    else
      LABEL="Copilot"
    fi
    if command -v claude >/dev/null 2>&1; then
      FALLBACK_LOG="${REVIEW_DIR}/r${ROUND}_review.${REVIEWER}.log"
      mv "$REVIEW_LOG" "$FALLBACK_LOG"
      if [ -f "$REVIEW_OUT" ]; then
        {
          echo "---- 応答（${LABEL}がコマンドを起動できなかったため、レビュー結果として扱わない）"
          cat "$REVIEW_OUT"
        } >> "$FALLBACK_LOG"
        rm -f "$REVIEW_OUT"
      fi
      echo "=== ${LABEL}が使えなかったので（${FALLBACK_REASON}）、Claudeでレビューし直します（${LABEL}の実行ログ: ${FALLBACK_LOG}） ==="
      if [ "$REVIEWER" = "codex" ]; then
        echo "PLAN_REVIEW_CODEX_MODEL : ${PLAN_REVIEW_CODEX_MODEL:-（未設定。gpt-6.1-solを使った）}"
        echo "PLAN_REVIEW_CODEX_EFFORT: ${PLAN_REVIEW_CODEX_EFFORT:-（未設定。highを使った）}"
        echo "今日はCodexが使えないと記録しました。今日のうちは、autoでClaudeを選びます（確かめ直すときは--recheckを付けます）。"
      else
        echo "PLAN_REVIEW_COPILOT_MODEL : ${PLAN_REVIEW_COPILOT_MODEL:-（未設定。Copilotの自動の選択）}"
        echo "PLAN_REVIEW_COPILOT_EFFORT: ${PLAN_REVIEW_COPILOT_EFFORT:-（未設定）}"
      fi
      REVIEWER="claude"
      run_review
    else
      echo "注意: ${LABEL}が使えませんでした（${FALLBACK_REASON}）。claudeコマンドが見つからないので、Claudeに切り替えられません。"
    fi
  fi

  echo "=== レビュー結果（r${ROUND}、${REVIEWER}） ==="
  if [ -f "$REVIEW_OUT" ]; then
    cat "$REVIEW_OUT"
    # 応答の末尾に改行が無いとき、次の見出しを同じ行に続けない。
    if [ -n "$(tail -c 1 "$REVIEW_OUT")" ]; then echo ""; fi
  else
    echo "（応答がありません。実行ログの末尾を示します）"
    tail -n 20 "$REVIEW_LOG"
  fi

  echo "=== 使ったモデル ==="
  if [ "$REVIEWER" = "codex" ]; then
    # 実際に使ったモデルと推論の強さは、codexが標準エラー出力に書く見出しから取り出す。
    grep -m 2 -E '^(model|reasoning effort): ' "$REVIEW_LOG" || echo "（見出しにモデルの行がありません）"
  elif [ "$REVIEWER" = "copilot" ]; then
    # 実際に使ったモデルとプレミアムリクエストの数は、copilotが書く利用量のJSONから取り出し、実行ログにも書く。
    if [ -f "$USAGE_FILE" ]; then
      USED_MODEL=$(tr -d '\r\n' < "$USAGE_FILE" | grep -o '"currentModel"[[:space:]]*:[[:space:]]*"[^"]*"' | sed 's/.*"\([^"]*\)"$/\1/')
      PREMIUM=$(tr -d '\r\n' < "$USAGE_FILE" | grep -o '"totalPremiumRequestCost"[[:space:]]*:[[:space:]]*[0-9.]*' | sed 's/.*:[[:space:]]*//')
      echo "model: ${USED_MODEL:-（利用量のファイルにモデルがありません）}"
      echo "premium requests: ${PREMIUM:-（利用量のファイルに数がありません）}"
      {
        echo "plan-review copilot model: ${USED_MODEL:-unknown}"
        echo "plan-review copilot premium requests: ${PREMIUM:-unknown}"
      } >> "$REVIEW_LOG"
    else
      echo "（利用量のファイルがありません: ${USAGE_FILE}）"
    fi
  else
    echo "model: ${MODEL}"
    echo "effort: ${EFFORT}"
  fi

  if [ -n "$TOOL_FAILURE" ]; then
    echo "=== 注意: Codexがコマンドを起動できず、リポジトリを読めていません（ログ: ${REVIEW_LOG}） ==="
    echo "$TOOL_FAILURE"
    echo "PLAN_REVIEW_CODEX_WINDOWS_SANDBOX: ${PLAN_REVIEW_CODEX_WINDOWS_SANDBOX:-（未設定。Windowsではunelevatedを使った）}"
  fi

  # 失敗したときは、環境変数が原因かどうかを見分けられるよう、値を示す。
  if [ "$REVIEW_STATUS" -ne 0 ]; then
    echo "=== ${REVIEWER}が終了コード${REVIEW_STATUS}で終わりました（ログ: ${REVIEW_LOG}） ==="
    if [ "$REVIEWER" = "codex" ]; then
      echo "PLAN_REVIEW_CODEX_MODEL : ${PLAN_REVIEW_CODEX_MODEL:-（未設定。gpt-6.1-solを使った）}"
      echo "PLAN_REVIEW_CODEX_EFFORT: ${PLAN_REVIEW_CODEX_EFFORT:-（未設定。highを使った）}"
      echo "PLAN_REVIEW_CODEX_WINDOWS_SANDBOX: ${PLAN_REVIEW_CODEX_WINDOWS_SANDBOX:-（未設定。Windowsではunelevatedを使った）}"
    elif [ "$REVIEWER" = "copilot" ]; then
      echo "PLAN_REVIEW_COPILOT_MODEL : ${PLAN_REVIEW_COPILOT_MODEL:-（未設定。Copilotの自動の選択）}"
      echo "PLAN_REVIEW_COPILOT_EFFORT: ${PLAN_REVIEW_COPILOT_EFFORT:-（未設定）}"
    else
      echo "PLAN_REVIEW_CLAUDE_MODEL : ${PLAN_REVIEW_CLAUDE_MODEL:-（未設定。opusを使った）}"
      echo "PLAN_REVIEW_CLAUDE_EFFORT: ${PLAN_REVIEW_CLAUDE_EFFORT:-（未設定。highを使った）}"
    fi
  fi

  # レビュー結果をエディタで開く（VS Codeのcodeコマンドがある場合だけ）。
  if [ -f "$REVIEW_OUT" ] && command -v code >/dev/null 2>&1; then
    code -r "$REVIEW_OUT" 2>/dev/null || true
  fi
}

# 前回の仕分け（TRIAGE）の集計から、「重大」の指摘がどれも直前の修正で足した仕組みの細部かを読み、
# CONVERGENCEに「はい」「いいえ」「不明」のどれかを入れる。後ろに付いた注記は無視する。
read_convergence() {
  local LINE
  LINE=$(tr -d '\r' < "$TRIAGE" | grep -m 1 'どれも直前の修正で足した仕組みの細部か：')
  case "${LINE#*細部か：}" in
    はい／いいえ*) CONVERGENCE="不明" ;;
    はい*) CONVERGENCE="はい" ;;
    いいえ*) CONVERGENCE="いいえ" ;;
    *) CONVERGENCE="不明" ;;
  esac
}

# 最後の回の判定と、次の行動を示す。条件は上から順に当てはめ、最初に当たったものに従う。
judge() {
  local VERDICT_LINE VERDICT FAILURE ANSWERED N NEXT
  # 応答の最後のVERDICT:の行を読む。末尾に空行や補足が付いていても読み取れる。
  # 語の直後は空白か行末に限る。「VERDICT: APPROVED_UNKNOWN」のような行をAPPROVEDと読まないため。
  VERDICT_LINE=""
  if [ -f "$REVIEW_OUT" ]; then
    VERDICT_LINE=$(tr -d '\r' < "$REVIEW_OUT" | grep '^VERDICT:' | tail -1)
  fi
  VERDICT=UNKNOWN
  if [[ $VERDICT_LINE =~ ^VERDICT:\ (APPROVED|REVISE|UNVERIFIED)([[:space:]]|$) ]]; then
    VERDICT="${BASH_REMATCH[1]}"
  fi

  echo "=== 判定（r${ROUND}） ==="
  # Codexがコマンドを起動できなかった印があれば、Planの記述だけに基づく応答なので、判定を採らない。
  FAILURE=$(grep -m 1 '^plan-review tool-failure: ' "$REVIEW_LOG" 2>/dev/null || true)
  if [ -f "$REVIEW_OUT" ] && [ -n "$FAILURE" ]; then
    VERDICT=UNVERIFIED
    echo "判定: ${VERDICT}（応答の行は「${VERDICT_LINE:-なし}」だが、実行ログに、コマンドを起動できなかった跡がある）"
    echo "$FAILURE"
  else
    echo "判定: ${VERDICT}（${VERDICT_LINE:-VERDICTの行がありません}）"
  fi

  ANSWERED=0
  N=1
  while [ "$N" -le "$((10#$ROUND))" ]; do
    if response_of "$N" >/dev/null; then ANSWERED=$((ANSWERED + 1)); fi
    N=$((N + 1))
  done
  echo "応答のあった回: ${ANSWERED}回"

  TRIAGE=""
  find_previous_round
  if [ "$PREV" -ge 1 ]; then
    TRIAGE="${REVIEW_DIR}/r$(printf "%02d" "$PREV")_triage.md"
    if [ ! -f "$TRIAGE" ]; then TRIAGE=""; fi
  fi
  CONVERGENCE=""
  if [ -n "$TRIAGE" ]; then read_convergence; fi

  case "$VERDICT" in
    APPROVED) NEXT="finish" ;;
    UNVERIFIED) NEXT="ask-unverified" ;;
    UNKNOWN) NEXT="ask-unknown" ;;
    *)
      if [ "$ANSWERED" -ge 3 ]; then
        NEXT="ask-limit"
      elif [ "$CONVERGENCE" = "はい" ] || [ "$CONVERGENCE" = "不明" ]; then
        NEXT="judge-convergence"
      else
        NEXT="triage"
      fi ;;
  esac
  echo "次の行動: ${NEXT}"

  case "$NEXT" in
    ask-limit|judge-convergence|triage)
      echo "前回の仕分け: ${TRIAGE:-（なし）}"
      echo "今回の仕分けの保存先: ${REVIEW_DIR}/r${ROUND}_triage.md" ;;
  esac
  if [ "$NEXT" = "judge-convergence" ]; then
    if [ "$CONVERGENCE" = "不明" ]; then
      echo "注意: 前回の仕分けの集計を読み取れません。ファイルを読んで判断してください。"
    fi
    echo "--- 前回足した仕組み ---"
    tr -d '\r' < "$TRIAGE" | awk '/^## /{ f = ($0 == "## 足した仕組み"); next } f'
    echo "---"
  fi
  if [ "$NEXT" != "finish" ]; then
    echo "新しい回のコマンド: $(show_command run)"
  fi
  if [ "$NEXT" != "triage" ]; then
    echo "完了のコマンド: $(show_command finish)"
  fi
}

# runとverdictの引数（Planと、任意の--reviewer）を読む。
parse_plan_args() {
  local PLAN_ARG=""
  REVIEWER_ARG=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --reviewer=*) REVIEWER_ARG="${1#--reviewer=}"; [ -n "$REVIEWER_ARG" ] || reviewer_value_error ;;
      --reviewer) [ -n "${2:-}" ] || reviewer_value_error; REVIEWER_ARG="$2"; shift ;;
      -*) usage ;;
      *) [ -z "$PLAN_ARG" ] || usage; PLAN_ARG="$1" ;;
    esac
    shift
  done
  [ -n "$PLAN_ARG" ] || usage
  if [ -n "$REVIEWER_ARG" ]; then check_reviewer "$REVIEWER_ARG" "引数"; fi
  set_plan "$PLAN_ARG"
}

cmd_prepare() {
  local WORD WANT_VALUE="" PLAN_ARG="" RECHECK="" COUNT NOTE
  [ $# -le 1 ] || usage
  # 利用者の引数は1つの文字列で受け取り、空白で区切る。
  REVIEWER_ARG=""
  set -f
  for WORD in ${1:-}; do
    if [ -n "$WANT_VALUE" ]; then
      REVIEWER_ARG="$WORD"
      WANT_VALUE=""
      continue
    fi
    case "$WORD" in
      --reviewer=*) REVIEWER_ARG="${WORD#--reviewer=}"; [ -n "$REVIEWER_ARG" ] || reviewer_value_error ;;
      --reviewer) WANT_VALUE="yes" ;;
      --recheck) RECHECK="yes" ;;
      *) PLAN_ARG="$WORD" ;;
    esac
  done
  set +f
  [ -z "$WANT_VALUE" ] || reviewer_value_error
  if [ -n "$RECHECK" ]; then rm -f "$CACHE_FILE"; fi

  if [ -n "$PLAN_ARG" ]; then
    set_plan "$PLAN_ARG"
    NOTE="引数で指定"
  else
    PLAN_ARG=$(ls -t plan/[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]_*.md 2>/dev/null | head -1)
    if [ -z "$PLAN_ARG" ]; then
      echo "エラー: plan/に、YYYYMMDD_<機能名>.mdの名前のPlanがありません。"
      exit 1
    fi
    COUNT=$(ls plan/[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]_*.md | wc -l | tr -d ' ')
    set_plan "$PLAN_ARG"
    NOTE="最も新しいもの。候補は${COUNT}件"
  fi

  select_reviewer
  echo "Plan: ${PLAN_FILE}（${NOTE}）"
  check_sections
  if [ -n "$MISSING" ]; then
    echo "必須の節: ${MISSING}が無い。下書きを利用者に確かめてPlanに足してから、次のコマンドを実行する"
  else
    echo "必須の節: そろっている"
  fi
  echo "次のコマンド: $(show_command run)"
}

cmd_run() {
  parse_plan_args "$@"
  # スナップショットより前に確かめる。あとで節を足すと、保存したPlanとレビューする側に送るPlanが食い違う。
  check_sections
  if [ -n "$MISSING" ]; then
    echo "エラー: ${PLAN_FILE}に、必須の節の${MISSING}がありません。"
    exit 1
  fi
  select_reviewer
  find_last_round
  if [ "$LAST" -ge 99 ]; then
    echo "エラー: 回の番号が99に達しています: ${REVIEW_DIR}"
    exit 1
  fi
  set_round $((LAST + 1))
  if ! mkdir -p "$REVIEW_DIR" || ! cp "$PLAN_FILE" "$BEFORE"; then
    echo "エラー: スナップショットを保存できません: ${BEFORE}"
    exit 1
  fi
  echo "レビュー対象: ${PLAN_FILE}"
  echo "今回の回: r${ROUND}（スナップショット: ${BEFORE}）"
  review
  judge
}

cmd_verdict() {
  parse_plan_args "$@"
  set_last_round
  judge
}

cmd_finish() {
  parse_plan_args "$@"
  set_last_round
  local USED FIRST
  USED=$(sed -n 's/^plan-review reviewer: //p' "$REVIEW_LOG" 2>/dev/null | head -1)

  echo "=== 差分（r${ROUND}_before → 今のPlan） ==="
  if [ ! -f "$BEFORE" ]; then
    echo "（スナップショットがありません: ${BEFORE}）"
  elif diff "$BEFORE" "$PLAN_FILE"; then
    echo "（差は無い。この回のあとにPlanを変えていない）"
  fi

  echo ""
  echo "=== レビュー完了 ==="
  echo "Planファイル    : $PLAN_FILE"
  echo "スナップショット: $BEFORE"
  echo "レビューする側  : ${USED:-不明}"
  if [ -f "$REVIEW_OUT" ]; then
    echo "応答            : $REVIEW_OUT"
  else
    echo "応答            : （なし）"
  fi
  echo "実行ログ        : $REVIEW_LOG"
  echo "履歴ディレクトリ: $REVIEW_DIR"
  if [ -f "$REVIEW_LOG" ]; then
    grep -m 3 -E '^plan-review (model|effort): ' "$REVIEW_LOG" | sed 's/^plan-review /指定した /'
    if [ "$USED" = "codex" ]; then
      grep -m 2 -E '^(model|reasoning effort): ' "$REVIEW_LOG" | sed 's/^/Codexが使った /'
    fi
  fi

  # 最後の回のレビュー結果と、最初のPlan（r01_before.md）と今のPlanの差分を、
  # エディタで開く（VS Codeのcodeコマンドがある場合だけ）。
  if command -v code >/dev/null 2>&1; then
    if [ -f "$REVIEW_OUT" ]; then code -r "$REVIEW_OUT" 2>/dev/null || true; fi
    FIRST="${REVIEW_DIR}/r01_before.md"
    if [ -f "$FIRST" ]; then
      code --diff "$FIRST" "$PLAN_FILE" 2>/dev/null || true
    fi
  fi
  return 0
}

# 今日のうちにCodexが使えなかった記録（中身は「日付<タブ>理由」の1行）。レビューの失敗で書き、prepareの--recheckで消す。
# 記録は利用者ごとの場所に置き、リポジトリには置かない。PLAN_REVIEW_CACHE_DIRで場所を変えられる。
# 使えたことは記録しない。使えたあとでも、利用上限などで同じ日に使えなくなることがあり、そのときは失敗で記録されるため。
CACHE_DIR="${PLAN_REVIEW_CACHE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/plan-review}"
CACHE_FILE="${CACHE_DIR}/codex-unavailable"

COMMAND="${1:-}"
[ $# -eq 0 ] || shift
case "$COMMAND" in
  prepare|run|verdict|finish)
    require_plan_dir
    "cmd_${COMMAND}" "$@" ;;
  *) usage ;;
esac
