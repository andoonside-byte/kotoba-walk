# Kotoba Walk データ構造・JSONスキーマ設計書 (DATA_SCHEMA.md)

将来の他言語追加、記事の自動更新、クラウド同期への移行を容易にするため、以下の3種類のデータを明確に分離して管理する。

1. **学習コンテンツデータ**（静的JSON：読み取り専用）
2. **育成・冒険イベントデータ**（静的JSON：読み取り専用）
3. **ユーザー保存データ**（`localStorage` ＋ JSONエクスポート/インポート対応）

---

## 1. 学習コンテンツデータ (`data/articles/{lang}.json`)

言語ごとにファイルを分割するか、言語コードをキーとした配列で管理する。

```json
{
  "langPrefix": "en",
  "langCode": "en-US",
  "langLabel": "英語",
  "cefr": "A2-B1",
  "articles": [
    {
      "id": "en-20261129-indoor-farms",
      "date": "2026-11-29",
      "title": "Indoor Farms Bring Fresh Vegetables to Cities",
      "titleJa": "屋内農園が都市に新鮮な野菜を届ける",
      "sentences": [
        {
          "id": 1,
          "text": "More cities around the world are now growing fresh vegetables inside tall buildings.",
          "ja": "世界中のより多くの都市が、今や高い建物の中で新鮮な野菜を育てています。"
        },
        {
          "id": 2,
          "text": "These indoor farms use bright LED lights and clean recycled water instead of soil.",
          "ja": "これらの屋内農園は、土の代わりに明るいLEDライトときれいな循環水を使います。"
        }
      ]
    }
  ]
}
```

### 設計ポイント
- `sentences` を1文単位の配列にすることで、単文リピート・ディクテーション・発音チェックの処理を全言語で共通化できる。
- 将来的に新しい記事が増えた場合、`articles` 配列の先頭に追加していくだけで履歴管理に対応できる。

---

## 2. 育成・冒険イベントデータ (`data/adventure_events.json`)

6日間サイクル（パズル6マス）の完了時に解放されるイベント定義。
分岐は複雑なツリーにせず、「前のイベントでの選択（`routeKey`）」に応じて次に参照するイベントIDを切り替えるシンプルな構造にする。

```json
{
  "character": {
    "defaultName": "たびまる",
    "description": "Kotoba Walkの言葉の旅を一緒に歩く小さな相棒"
  },
  "events": [
    {
      "id": "ep01",
      "step": 1,
      "title": "はじまりの草原",
      "image": "assets/images/ep01_meadow.png",
      "story": "小さなリュックを背負って、はじめての旅に出発しました。遠くに花の咲く丘と、静かな森の入り口が見えます。",
      "choices": [
        {
          "id": "hill",
          "label": "花の咲く丘へ進む",
          "nextEventId": "ep02_hill"
        },
        {
          "id": "forest",
          "label": "静かな森の奥へ進む",
          "nextEventId": "ep02_forest"
        }
      ]
    },
    {
      "id": "ep02_hill",
      "step": 2,
      "title": "花の咲く丘での発見",
      "image": "assets/images/ep02_hill.png",
      "story": "色とりどりの花が咲く丘で、旅人のおじいさんから古い地図をもらいました。",
      "choices": [
        {
          "id": "river",
          "label": "川沿いの小道を行く",
          "nextEventId": "ep03_river"
        },
        {
          "id": "village",
          "label": "ふもとの村に立ち寄る",
          "nextEventId": "ep03_village"
        }
      ]
    }
  ]
}
```

### 設計ポイント
- 選択肢（`choices`）に `nextEventId` を持たせることで、分岐も合流もJSONの書き換えだけで柔軟に表現できる。
- MVP（18日間・3イベント）では、Step 1（1本）→ Step 2（2分岐）→ Step 3（2〜4分岐、または合流して2本）の最小構成からスタートする。

---

## 3. ユーザー保存データ (`localStorage` & バックアップJSON)

- **`localStorage` キー名**：`kotoba_walk_user_data_v1`
- **バックアップ出力ファイル名**：`kotoba-walk-backup-YYYY-MM-DD.json`

「学習設定・履歴」と「育成・アルバム」のキーを内部で明確に分離し、1つのルートオブジェクト（バージョン付きJSON）としてエクスポート・インポート可能にする。

```json
{
  "appName": "Kotoba Walk",
  "schemaVersion": 1,
  "exportedAt": "2026-11-29T18:00:00+09:00",
  "preferences": {
    "lang": "en",
    "fontScale": "md",
    "playbackSpeed": 1.0,
    "showOrig": true,
    "showJa": true
  },
  "learning": {
    "completedDates": [
      "2026-11-29",
      "2026-11-30"
    ],
    "totalStudyDays": 2,
    "lastStudiedDate": "2026-11-30"
  },
  "adventure": {
    "characterName": "たびまる",
    "currentEventId": "ep01",
    "puzzleOpenedCells": [0, 3],
    "lastPuzzleOpenedDate": "2026-11-30",
    "album": [
      {
        "eventId": "ep01",
        "title": "はじまりの草原",
        "image": "assets/images/ep01_meadow.png",
        "story": "小さなリュックを背負って、はじめての旅に出発しました。",
        "chosenOptionId": "hill",
        "chosenLabel": "花の咲く丘へ進む",
        "completedAt": "2026-12-04"
      }
    ]
  }
}
```

### 設計ポイント
- `puzzleOpenedCells`：0〜5のどのマスが開いているかを配列で保持する（順番に開けても、ランダムに開けても表現可能）。
- `lastPuzzleOpenedDate`：`YYYY-MM-DD` 形式（ローカルタイム基準）で保持し、同じ日に複数回学習してもパズル解放が1日1マスを超えないように制御する。
- `schemaVersion`：将来の機能追加時にデータ移行（マイグレーション）ができるようにバージョン番号を持たせる。