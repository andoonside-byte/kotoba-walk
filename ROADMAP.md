# Kotoba Walk 開発ロードマップ & Antigravity 起動ガイド (ROADMAP.md)

## 1. 推奨ディレクトリ構成

Antigravityで `kotoba-walk` プロジェクトを立ち上げる際のシンプルな構成案です（Vite + Vanilla JS または Vite + React どちらでも可。軽量さとメンテナンスのしやすさから、まずは **Vite + Vanilla TypeScript/JavaScript** または **Vite + React** を推奨します）。

```
kotoba-walk/
├── docs/
│   ├── SPEC.md                 # Kotoba Walk 全体仕様書
│   ├── DATA_SCHEMA.md          # JSONデータ設計書
│   ├── ROADMAP.md              # 本ファイル
│   └── reference_prototype.html # Geminiで作成した動作済みプロトタイプ（任意）
├── public/
│   ├── manifest.json           # PWA設定（name: "Kotoba Walk" / iOSホーム画面追加用）
│   └── assets/
│       └── images/             # パズル・アルバム用イラスト（初期はSVG仮画像でOK）
├── src/
│   ├── data/
│   │   ├── articles.json       # 英・仏・西のニュース記事データ
│   │   └── adventure.json      # 18日間・3イベント分のストーリーデータ
│   ├── core/
│   │   ├── tts.js              # ネイティブ音声自動選択・読み上げエンジン
│   │   ├── stt.js              # マイク音声認識エンジン
│   │   ├── diff.js             # LCSベースの単語比較ロジック
│   │   └── storage.js          # localStorage読み書き・JSONバックアップ/復元
│   ├── features/
│   │   ├── learning/           # リスニング・ディクテーション・発音チェックUI
│   │   └── adventure/          # 6分割パズル・イベント発生・冒険アルバムUI
│   └── main.js / App.jsx
└── index.html
```

## 2. 段階的な開発ステップ

最初からすべてを完璧に作らず、以下の順で1段階ずつ動作確認しながら進めます。

### Phase 1：プロジェクト基盤と既存学習機能の移植
* アプリ名「**Kotoba Walk**」として、ViteプロジェクトとPWA基本設定（`manifest.json`）を作成する。
* 動作実績のある既存プロトタイプ（`reference_prototype.html`）の学習機能・TTS音声選択ロジック・UIデザインをモジュール分割して移植する。
* **ゴール**：iOS Safari / PCブラウザで、英・仏・西の学習機能がプロトタイプと同等に軽快に動くこと。

### Phase 2：バックアップ機能 & 育成・パズル基盤（MVP）の実装
* 設定メニューに「データ書き出し（`kotoba-walk-backup-YYYY-MM-DD.json`）」「データ復元（JSON）」を追加する。
* 4つ目のタブ（またはヘッダーアイコン）として「冒険・アルバム」画面を追加する。
* 6分割パズル（初期はSVGの仮イラストでOK）、1日1マス解放ロジック、6日目のストーリー表示＋2択選択、アルバムへの保存機能を実装する。
* 開発・テスト用に「1マス進める（デバッグボタン）」を用意し、18日間・3イベントの流れを数分で通して確認できるようにする。
* **ゴール**：学習完了 → パズル1マス解放 → 6日目イベント → 選択 → アルバム記録の一連の体験が動くこと。

### Phase 3：実使用テスト & コンテンツ充実
* 静的ホスティング（GitHub Pages / Vercel / Firebase Hosting）へデプロイし、自分のiPhoneのホーム画面に追加して1〜2週間使ってみる。
* 仮イラストを好みのキャラクターイラストに差し替える。
* ニュース記事の追加方法（手動JSON追加、または将来的にLLMスクリプトでの自動生成）を整える。

## 3. Antigravity に最初に渡すプロンプト（コピペ用）

`kotoba-walk/docs/` フォルダに `SPEC.md`、`DATA_SCHEMA.md`、`ROADMAP.md`（および手元にあれば `reference_prototype.html`）を入れた状態で、Antigravityのチャット欄に以下をそのまま貼り付けて開始してください。

```
このフォルダ内の docs/SPEC.md、docs/DATA_SCHEMA.md、docs/ROADMAP.md をすべて読み込んでください。
（※ docs/reference_prototype.html も入っている場合は、そのUIと音声選択ロジックも参考にしてください）

開発するアプリの名称は「Kotoba Walk」（プロジェクト名: kotoba-walk）です。画面タイトルや PWA の manifest.json にもこの名称を設定してください。

内容を理解したら、まずはコードを書く前に以下の2点を確認・提案してください：
1. この要件に最も適した軽量なフロントエンド構成（Vite + React か Vite + Vanilla JS かなど）の提案
2. Phase 1（プロジェクト基盤の立ち上げと語学学習コア機能の移植）の具体的な作業手順

合意できたら Phase 1 から順番に進めましょう。
```