#!/usr/bin/env python3
"""
Kotoba Walk ニュース音声（MP3）自動生成スクリプト

処理の流れ:
1. data/news/YYYY-MM-DD.json を読み込み、英・仏・西それぞれの4文を取得
2. edge-tts（Microsoft ニューラル音声）で1文ごとに軽量MP3を生成
   出力先: data/audio/YYYY-MM-DD/{lang}-{1..4}.mp3
3. 各文JSONに "audio" パス、各記事JSONに "audioVoice" を記録して保存
4. 保持日数を超えた古い data/audio/YYYY-MM-DD/ フォルダを自動整理（テキストJSONは保持）

使い方:
  python3 scripts/generate-audio.py                    # 最新日を対象
  python3 scripts/generate-audio.py --date 2026-11-29  # 指定日を対象
  python3 scripts/generate-audio.py --all              # 全日付を対象
  python3 scripts/generate-audio.py --force            # 既存MP3を上書き再生成
"""

from __future__ import annotations

import argparse
import asyncio
import json
import re
import shutil
import sys
from pathlib import Path

import edge_tts

ROOT_DIR = Path(__file__).resolve().parent.parent
NEWS_DIR = ROOT_DIR / "data" / "news"
AUDIO_DIR = ROOT_DIR / "data" / "audio"
INDEX_FILE = NEWS_DIR / "index.json"

# 言語ごとの自然なニュース読み上げ用ニューラル音声
VOICE_MAP: dict[str, dict[str, str]] = {
    "en": {"voice": "en-US-JennyNeural", "label": "Jenny (en-US)"},
    "fr": {"voice": "fr-FR-DeniseNeural", "label": "Denise (fr-FR)"},
    "es": {"voice": "es-ES-ElviraNeural", "label": "Elvira (es-ES)"},
}

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


async def synthesize_with_retry(text: str, voice: str, out_path: Path, retries: int = 3) -> None:
    """1文のテキストをMP3として保存（一時エラー時は最大3回リトライ）"""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = out_path.with_suffix(".tmp.mp3")

    last_err: Exception | None = None
    for attempt in range(1, retries + 1):
        try:
            communicate = edge_tts.Communicate(text=text, voice=voice)
            await communicate.save(str(tmp_path))
            if not tmp_path.exists() or tmp_path.stat().st_size < 1000:
                raise RuntimeError("生成されたMP3ファイルが空または極小です")
            tmp_path.replace(out_path)
            return
        except Exception as err:  # noqa: BLE001
            last_err = err
            if tmp_path.exists():
                tmp_path.unlink(missing_ok=True)
            if attempt < retries:
                wait_sec = attempt * 2
                print(f"  リトライ ({attempt}/{retries}): {err} ({wait_sec}秒待機)", flush=True)
                await asyncio.sleep(wait_sec)

    raise RuntimeError(f"音声生成に失敗しました ({out_path.name}): {last_err}")


async def process_date(date_str: str, force: bool = False) -> int:
    """指定日のニュースJSONに対して英・仏・西のMP3を生成しJSONへリンクを追記"""
    news_file = NEWS_DIR / f"{date_str}.json"
    if not news_file.exists():
        raise FileNotFoundError(f"ニュースJSONが見つかりません: {news_file}")

    payload = json.loads(news_file.read_text(encoding="utf-8"))
    articles = payload.get("articles") or {}
    generated_count = 0

    for lang_key, article in articles.items():
        voice_info = VOICE_MAP.get(lang_key)
        if not voice_info:
            continue

        voice_id = voice_info["voice"]
        sentences = article.get("sentences") or []
        all_ok = True

        for idx, sentence in enumerate(sentences, start=1):
            text = str(sentence.get("text") or "").strip()
            if not text:
                continue

            rel_audio = f"data/audio/{date_str}/{lang_key}-{idx}.mp3"
            abs_audio = ROOT_DIR / rel_audio

            if force or not abs_audio.exists() or abs_audio.stat().st_size < 1000:
                print(f"[{date_str}][{lang_key}-{idx}] 生成中 ({voice_id})...", flush=True)
                await synthesize_with_retry(text=text, voice=voice_id, out_path=abs_audio)
                generated_count += 1
            else:
                print(f"[{date_str}][{lang_key}-{idx}] 既存MP3を使用", flush=True)

            if abs_audio.exists():
                sentence["audio"] = rel_audio
            else:
                all_ok = False

        if all_ok and sentences:
            article["audioVoice"] = voice_info["label"]

    news_file.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    return generated_count


def cleanup_old_audio(keep_days: int) -> None:
    """保持日数を超えた古い音声フォルダを削除し、該当JSONのaudio参照も除去する"""
    if keep_days <= 0 or not AUDIO_DIR.exists():
        return

    date_dirs = sorted(
        [p for p in AUDIO_DIR.iterdir() if p.is_dir() and DATE_RE.match(p.name)],
        key=lambda p: p.name,
        reverse=True,
    )
    stale_dirs = date_dirs[keep_days:]
    for d in stale_dirs:
        print(f"[cleanup] 保持期間外のため音声フォルダを削除: {d.name}", flush=True)
        shutil.rmtree(d, ignore_errors=True)

        news_file = NEWS_DIR / f"{d.name}.json"
        if news_file.exists():
            try:
                payload = json.loads(news_file.read_text(encoding="utf-8"))
                changed = False
                for article in (payload.get("articles") or {}).values():
                    if "audioVoice" in article:
                        article.pop("audioVoice", None)
                        changed = True
                    for s in article.get("sentences") or []:
                        if "audio" in s:
                            s.pop("audio", None)
                            changed = True
                if changed:
                    news_file.write_text(
                        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
                        encoding="utf-8",
                    )
            except Exception as err:  # noqa: BLE001
                print(f"[cleanup] JSON更新スキップ ({d.name}): {err}", flush=True)


def resolve_target_dates(args: argparse.Namespace) -> list[str]:
    if args.date:
        if not DATE_RE.match(args.date):
            raise ValueError(f"日付形式が不正です（YYYY-MM-DD）: {args.date}")
        return [args.date]

    if args.all:
        return sorted(
            [p.stem for p in NEWS_DIR.glob("*.json") if DATE_RE.match(p.stem)],
            reverse=True,
        )

    if INDEX_FILE.exists():
        index_data = json.loads(INDEX_FILE.read_text(encoding="utf-8"))
        latest = str(index_data.get("latestDate") or "").strip()
        if DATE_RE.match(latest):
            return [latest]

    dates = sorted(
        [p.stem for p in NEWS_DIR.glob("*.json") if DATE_RE.match(p.stem)],
        reverse=True,
    )
    if not dates:
        raise RuntimeError("対象となるニュースJSONが見つかりません")
    return [dates[0]]


async def main_async(args: argparse.Namespace) -> None:
    target_dates = resolve_target_dates(args)
    total_generated = 0

    for date_str in target_dates:
        count = await process_date(date_str, force=args.force)
        total_generated += count

    cleanup_old_audio(args.keep_days)
    print(f"=== 音声MP3生成完了（新規生成: {total_generated} ファイル）===", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description="Kotoba Walk MP3音声生成スクリプト")
    parser.add_argument("--date", default="", help="対象日付（YYYY-MM-DD）。未指定時は最新日")
    parser.add_argument("--all", action="store_true", help="全日付のニュースJSONを対象にする")
    parser.add_argument("--force", action="store_true", help="既存のMP3ファイルも上書き再生成する")
    parser.add_argument("--keep-days", type=int, default=30, help="音声MP3の保持日数（デフォルト30日）")
    args = parser.parse_args()

    try:
        asyncio.run(main_async(args))
    except Exception as err:  # noqa: BLE001
        print(f"エラー: {err}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
