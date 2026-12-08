#!/usr/bin/env python3
"""Generate hash-addressed multi-character neural voice packs from #lang lsl worlds."""

from __future__ import annotations

import argparse
import base64
import concurrent.futures
import hashlib
import io
import json
import os
import random
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import wave
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

DEFAULT_OUT_DIR = "adapters/browser/web/assets/voice"
DEFAULT_GEMINI_TTS_MODEL = "gemini-3.8-flash-tts"
GEMINI_TTS_FALLBACK_CHAIN: tuple[str, ...] = (
    "gemini-3.8-flash-tts",
    "gemini-3.8-flash-lite-tts",
    "gemini-2.5-flash-preview-tts",
)
GEMINI_INTERACTIONS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions"

SPEAKER_PROFILES: dict[str, dict[str, str]] = {
    "narrator": {
        "profile": "narrator",
        "geminiVoice": "Kore",
        "edgeVoice": "en-GB-SoniaNeural",
    },
    "barkeep": {
        "profile": "merchant",
        "geminiVoice": "Charon",
        "edgeVoice": "en-GB-RyanNeural",
    },
    "merchant": {
        "profile": "merchant",
        "geminiVoice": "Charon",
        "edgeVoice": "en-GB-RyanNeural",
    },
    "hawker": {
        "profile": "merchant",
        "geminiVoice": "Charon",
        "edgeVoice": "en-GB-RyanNeural",
    },
    "seller": {
        "profile": "merchant",
        "geminiVoice": "Charon",
        "edgeVoice": "en-GB-RyanNeural",
    },
    "patron": {
        "profile": "patron",
        "geminiVoice": "Puck",
        "edgeVoice": "en-US-GuyNeural",
    },
    "visitor": {
        "profile": "patron",
        "geminiVoice": "Puck",
        "edgeVoice": "en-US-GuyNeural",
    },
    "larry": {
        "profile": "patron",
        "geminiVoice": "Puck",
        "edgeVoice": "en-US-GuyNeural",
    },
    "narrator-alt": {
        "profile": "narrator-alt",
        "geminiVoice": "Aoede",
        "edgeVoice": "en-US-AriaNeural",
    },
    "reporter": {
        "profile": "narrator-alt",
        "geminiVoice": "Aoede",
        "edgeVoice": "en-US-AriaNeural",
    },
    "radio": {
        "profile": "narrator-alt",
        "geminiVoice": "Fenrir",
        "edgeVoice": "en-GB-ThomasNeural",
    },
}

ROLE_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("barkeep", re.compile(r"\b(?:barkeep|bartender|barman|lefty)\b", re.IGNORECASE)),
    ("hawker", re.compile(r"\bhawker\b", re.IGNORECASE)),
    ("seller", re.compile(r"\b(?:seller|peddler)\b", re.IGNORECASE)),
    (
        "merchant",
        re.compile(
            r"\b(?:merchant|vendor|shopkeeper|outfitter|proprietor|curator|chef|sysop)\b",
            re.IGNORECASE,
        ),
    ),
    ("narrator-alt", re.compile(r"\bnarrator[-_\s]*alt\b", re.IGNORECASE)),
    (
        "radio",
        re.compile(r"\b(?:radio|announcer|shortwave|bbc)\b", re.IGNORECASE),
    ),
    (
        "reporter",
        re.compile(
            r"\b(?:reporter|journalist|correspondent|announcer|radio|anchor|editor)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "patron",
        re.compile(
            r"\b(?:patron|visitor|guest|traveler|detective|inspector|attorney|guide|scout|ferryman|larry)\b",
            re.IGNORECASE,
        ),
    ),
]

NON_SPEAKER_PREFIXES: frozenset[str] = frozenset(
    {
        "http",
        "https",
        "portal",
        "portals",
        "route",
        "routes",
        "exits",
        "inventory",
        "status",
        "warning",
        "error",
        "note",
        "tip",
        "serial",
        "license",
        "certificate",
        "build mode",
        "visible objects",
        "authentication status",
        "scene",
        "title",
        "subtitle",
        "intro",
        "audio",
        "rate",
        "voice",
        "speech",
        "id",
        "url",
        "summary",
        "description",
        "clue verified",
        "evidence",
        "flight network",
        "portal floorplan",
        "site map",
        "trail map",
        "found",
        "no records",
        "read",
    }
)

_MD_IMAGE_RE = re.compile(
    r"!\[([^\]]*)\]\((?:\((?:[^()\n]|\([^()\n]*\))*\)|[^()\n])+\)"
)
_MD_LINK_RE = re.compile(
    r"\[([^\]]+)\]\((?:\((?:[^()\n]|\([^()\n]*\))*\)|[^()\n])+\)"
)
_WIKI_PIPED_RE = re.compile(r"\[\[([^|\]]+)\|([^\]]+)\]\]")
_WIKI_PLAIN_RE = re.compile(r"\[\[([^\]]+)\]\]")
_HTTP_VERB_PATH_RE = re.compile(r"\b(?:GET|POST|PUT|PATCH|DELETE|HEAD)\s+/[^\s)]*")
_HTTP_STATUS_RE = re.compile(r"\bHTTP\s+\d{3}\b[:\-]?", re.IGNORECASE)
_HEADING_RE = re.compile(r"^\s*#{1,6}\s+(.+)$", re.MULTILINE)
_BLOCKQUOTE_RE = re.compile(r"^\s*>\s?", re.MULTILINE)
_LIST_BULLET_RE = re.compile(r"^\s*(?:[-*+]|\d+\.)\s+", re.MULTILINE)
_EMPHASIS_RE = re.compile(r"(\*\*|__|\*|_|~~)")
_JSON_KEY_RE = re.compile(r'"([A-Za-z0-9_-]+)"\s*:')
_BRACES_RE = re.compile(r"[{}\[\]]")
_CODE_FENCE_RE = re.compile(r"```[^\n]*\n?([\s\S]*?)```")
_INLINE_CODE_RE = re.compile(r"`([^`]*)`")
_TEMPLATE_SLOT_RE = re.compile(r"(?<!\[)\[(?!\[)[^\]]+\](?!\()")


def sanitize_for_speech(raw: str) -> str:
    text = str(raw or "")
    text = _CODE_FENCE_RE.sub(r"\1", text)
    text = _INLINE_CODE_RE.sub(r"\1", text)
    text = _WIKI_PIPED_RE.sub(r"\2", text)
    text = _WIKI_PLAIN_RE.sub(lambda m: re.sub(r"[-_]+", " ", m.group(1)), text)
    text = _MD_IMAGE_RE.sub(r"\1", text)
    text = _MD_LINK_RE.sub(r"\1", text)
    text = _HTTP_VERB_PATH_RE.sub("", text)
    text = _HTTP_STATUS_RE.sub("", text)
    text = _HEADING_RE.sub(r"\1.", text)
    text = _BLOCKQUOTE_RE.sub("", text)
    text = _LIST_BULLET_RE.sub("", text)
    text = _EMPHASIS_RE.sub("", text)
    text = _JSON_KEY_RE.sub(r"\1:", text)
    text = _BRACES_RE.sub(" ", text)
    return re.sub(r"\s+", " ", text).strip()


def normalize_speech_text(raw: str) -> str:
    return re.sub(r"\s+", " ", sanitize_for_speech(raw)).strip()


def normalize_speaker_id(speaker: str) -> str:
    clean = re.sub(r"[^a-z0-9_-]+", "-", str(speaker or "narrator").strip().lower()).strip("-")
    return clean or "narrator"


def compute_voice_clip_hash(text: str, speaker: str = "narrator") -> str:
    norm_text = normalize_speech_text(text)
    norm_speaker = normalize_speaker_id(speaker)
    payload = f"{norm_speaker}|{norm_text}".encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def compute_text_only_hash(text: str) -> str:
    norm_text = normalize_speech_text(text)
    return hashlib.sha256(norm_text.encode("utf-8")).hexdigest()


def classify_role(descriptor: str) -> str:
    text = str(descriptor or "").strip()
    if not text:
        return ""
    for role, pattern in ROLE_PATTERNS:
        if pattern.search(text):
            return role
    return ""


def detect_speaker_from_line(
    text: str,
    people_meta: dict[str, str] | None = None,
    rule_target: str = "",
) -> str:
    raw = str(text or "").strip()
    prefix_match = re.match(
        r'^([A-Za-z][A-Za-z0-9 _.\'-]{0,48}):\s+(?:["“]([\s\S]+)["”]|([\s\S]+))$',
        raw,
    )
    if prefix_match:
        raw_prefix = prefix_match.group(1).strip()
        if raw_prefix.lower() not in NON_SPEAKER_PREFIXES:
            role = classify_role(raw_prefix)
            if role:
                return role
            words = raw_prefix.split()
            if 1 <= len(words) <= 3:
                return normalize_speaker_id(raw_prefix)

    if people_meta:
        for person_name, descriptor in people_meta.items():
            escaped = re.escape(person_name)
            first_word = re.escape(person_name.split()[0])
            if re.match(rf"^{escaped}\b", raw, re.IGNORECASE) or (
                len(person_name.split()[0]) >= 3
                and re.match(rf"^{first_word}\s+[a-z]+", raw, re.IGNORECASE)
            ):
                role = classify_role(f"{person_name} {descriptor}")
                return role or "patron"

    if rule_target and people_meta:
        target_key = rule_target.strip()
        for person_name, descriptor in people_meta.items():
            if target_key.lower() == person_name.lower():
                role = classify_role(f"{person_name} {descriptor}")
                return role or "patron"

    if rule_target:
        role = classify_role(rule_target)
        if role:
            return role

    return "narrator"


def resolve_voice_profile(
    speaker: str = "narrator", voice_map: dict[str, Any] | None = None
) -> dict[str, str]:
    norm = normalize_speaker_id(speaker)
    base = SPEAKER_PROFILES.get(norm)
    if not base:
        role = classify_role(norm)
        base = SPEAKER_PROFILES.get(role, SPEAKER_PROFILES["narrator"])

    profile_name = base["profile"]
    gemini_voice = base["geminiVoice"]
    edge_voice = base["edgeVoice"]

    if voice_map:
        override = voice_map.get(norm) or voice_map.get(profile_name)
        if isinstance(override, str) and override.strip():
            gemini_voice = override.strip()
            edge_voice = override.strip()
        elif isinstance(override, dict):
            gemini_voice = str(
                override.get("geminiVoice") or override.get("gemini") or gemini_voice
            )
            edge_voice = str(
                override.get("edgeVoice") or override.get("edge") or edge_voice
            )

    return {
        "speaker": norm,
        "profile": profile_name,
        "geminiVoice": gemini_voice,
        "edgeVoice": edge_voice,
    }


def _unescape_lsl_string(raw: str) -> str:
    return (
        raw.replace('\\"', '"')
        .replace("\\n", " ")
        .replace("\\t", " ")
        .replace("\\\\", "\\")
    )


def _extract_quoted_strings(fragment: str) -> list[str]:
    return [
        _unescape_lsl_string(m.group(1))
        for m in re.finditer(r'"((?:[^"\\]|\\.)*)"', fragment)
    ]


def extract_lines_from_lsl(lsl_path: Path) -> list[dict[str, str]]:
    content = lsl_path.read_text(encoding="utf-8")
    world_name = lsl_path.stem
    lines = content.splitlines()

    people_meta: dict[str, str] = {}
    for line in lines:
        stripped = line.strip()
        m_person = re.match(
            r"^(?:The\s+)?([A-Z][A-Za-z0-9 _'-]+?)\s+is\s+(?:a|an)\s+(?:person|Guest|Traveler)\b",
            stripped,
        )
        if m_person:
            name = m_person.group(1).strip()
            people_meta.setdefault(name, "")
    for line in lines:
        stripped = line.strip()
        m_desc = re.match(
            r'^The\s+description\s+of\s+([A-Za-z0-9 _\'-]+?)\s+is\s+"((?:[^"\\]|\\.)*)"\s*\.',
            stripped,
        )
        if m_desc:
            target = m_desc.group(1).strip()
            desc = _unescape_lsl_string(m_desc.group(2))
            if target in people_meta:
                people_meta[target] = desc

    extracted: list[dict[str, str]] = []
    current_rule_target = ""

    def add_line(raw_text: str, speaker: str, kind: str) -> None:
        if _TEMPLATE_SLOT_RE.search(raw_text):
            return
        clean = normalize_speech_text(raw_text)
        if not clean:
            return
        extracted.append(
            {
                "world": world_name,
                "kind": kind,
                "speaker": normalize_speaker_id(speaker),
                "text": clean,
            }
        )

    for raw_line in lines:
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            continue

        m_meta = re.match(r'^(Title|Subtitle|Intro)\s+is\s+"((?:[^"\\]|\\.)*)"\s*\.', stripped)
        if m_meta:
            add_line(_unescape_lsl_string(m_meta.group(2)), "narrator", m_meta.group(1).lower())
            continue

        m_desc = re.match(
            r'^The\s+description\s+of\s+([A-Za-z0-9 _\'-]+?)\s+is\s+"((?:[^"\\]|\\.)*)"\s*\.',
            stripped,
        )
        if m_desc:
            add_line(_unescape_lsl_string(m_desc.group(2)), "narrator", "description")
            continue

        m_rule_hdr = re.match(
            r"^(?:Before|Check|Instead|Carry out|Report)\b([^:]*):", stripped
        )
        if m_rule_hdr:
            hdr = m_rule_hdr.group(1)
            m_talk = re.search(
                r"\b(?:talking to|using|examining)\s+(?:the\s+)?([A-Z][A-Za-z0-9 _'-]+?)(?:\s+when\b|$)",
                hdr,
            )
            current_rule_target = m_talk.group(1).strip() if m_talk else ""

        for m_say in re.finditer(r'\bsay\s+"((?:[^"\\]|\\.)*)"', stripped):
            text = _unescape_lsl_string(m_say.group(1))
            speaker = detect_speaker_from_line(text, people_meta, current_rule_target)
            add_line(text, speaker, "say")

        for m_refuse in re.finditer(r'\brefuse\s+(?:\d{3}\s+)?with\s+"((?:[^"\\]|\\.)*)"', stripped):
            text = _unescape_lsl_string(m_refuse.group(1))
            speaker = detect_speaker_from_line(text, people_meta, "")
            add_line(text, speaker, "refuse")

        if stripped.endswith("."):
            current_rule_target = ""

    return extracted


def resolve_edge_tts_bin(repo_root: Path) -> str | None:
    env_bin = os.environ.get("EDGE_TTS_BIN", "").strip()
    if env_bin and Path(env_bin).is_file():
        return env_bin
    which_bin = shutil.which("edge-tts")
    if which_bin:
        return which_bin
    candidates = (
        repo_root / ".venv" / "bin" / "edge-tts",
        repo_root.parent / "www" / "apps" / "oxen" / ".venv" / "bin" / "edge-tts",
        Path.home() / "vcs" / "github.com" / "e12e" / "www" / "apps" / "oxen" / ".venv" / "bin" / "edge-tts",
    )
    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)
    return None


def wrap_pcm16_as_wav(pcm_bytes: bytes, sample_rate: int = 24000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm_bytes)
    return buf.getvalue()


def resolve_ffmpeg_bin() -> str | None:
    which_ff = shutil.which("ffmpeg")
    if which_ff:
        return which_ff
    for candidate in ("/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"):
        if Path(candidate).is_file():
            return candidate
    return None


def transcode_audio_bytes(
    raw_bytes: bytes,
    input_fmt: str,
    out_path: Path,
    audio_format: str = "opus",
) -> tuple[Path, str]:
    ffmpeg_bin = resolve_ffmpeg_bin()
    if audio_format == "opus":
        if not ffmpeg_bin:
            raise RuntimeError("ffmpeg is required to encode Ogg Opus audio.")
        target = out_path.with_suffix(".ogg")
        tmp_fd, tmp_name = tempfile.mkstemp(dir=target.parent, prefix=f".{target.stem}.", suffix=".tmp.ogg")
        os.close(tmp_fd)
        try:
            subprocess.run(
                [
                    ffmpeg_bin,
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-f",
                    input_fmt,
                    "-i",
                    "pipe:0",
                    "-c:a",
                    "libopus",
                    "-b:a",
                    "32k",
                    "-vbr",
                    "on",
                    "-compression_level",
                    "10",
                    "-application",
                    "audio",
                    "-ar",
                    "48000",
                    "-ac",
                    "1",
                    "-f",
                    "ogg",
                    "-y",
                    tmp_name,
                ],
                input=raw_bytes,
                check=True,
                capture_output=True,
            )
            os.replace(tmp_name, target)
            return target, "audio/ogg"
        except subprocess.CalledProcessError as err:
            Path(tmp_name).unlink(missing_ok=True)
            stderr_txt = (err.stderr or b"").decode("utf-8", errors="replace").strip()
            raise RuntimeError(f"ffmpeg opus encode failed ({err.returncode}): {stderr_txt}") from err
        except Exception:
            Path(tmp_name).unlink(missing_ok=True)
            raise

    if input_fmt == "mp3":
        target = out_path.with_suffix(".mp3")
        tmp_fd, tmp_name = tempfile.mkstemp(dir=target.parent, suffix=".tmp.mp3")
        os.close(tmp_fd)
        try:
            Path(tmp_name).write_bytes(raw_bytes)
            os.replace(tmp_name, target)
            return target, "audio/mpeg"
        except Exception:
            Path(tmp_name).unlink(missing_ok=True)
            raise

    if ffmpeg_bin:
        target = out_path.with_suffix(".mp3")
        tmp_fd, tmp_name = tempfile.mkstemp(dir=target.parent, suffix=".tmp.mp3")
        os.close(tmp_fd)
        try:
            subprocess.run(
                [
                    ffmpeg_bin,
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-f",
                    input_fmt,
                    "-i",
                    "pipe:0",
                    "-codec:a",
                    "libmp3lame",
                    "-q:a",
                    "4",
                    "-f",
                    "mp3",
                    "-y",
                    tmp_name,
                ],
                input=raw_bytes,
                check=True,
                capture_output=True,
            )
            os.replace(tmp_name, target)
            return target, "audio/mpeg"
        except Exception:
            Path(tmp_name).unlink(missing_ok=True)
            raise

    out_wav = out_path.with_suffix(".wav")
    tmp_fd, tmp_name = tempfile.mkstemp(dir=out_wav.parent, suffix=".tmp.wav")
    os.close(tmp_fd)
    Path(tmp_name).write_bytes(raw_bytes)
    os.replace(tmp_name, out_wav)
    return out_wav, "audio/wav"


def extract_gemini_audio_payload(body: dict[str, Any]) -> tuple[str, str]:
    output_audio = body.get("output_audio")
    if isinstance(output_audio, dict) and isinstance(output_audio.get("data"), str) and output_audio["data"]:
        mime = str(output_audio.get("mime_type") or output_audio.get("mimeType") or "audio/wav")
        return output_audio["data"], mime

    items: list[dict[str, Any]] = []
    for step in body.get("steps", []) if isinstance(body.get("steps"), list) else []:
        if not isinstance(step, dict):
            continue
        if isinstance(step.get("content"), list):
            items.extend(c for c in step["content"] if isinstance(c, dict))
        if isinstance(step.get("outputs"), list):
            items.extend(o for o in step["outputs"] if isinstance(o, dict))
    if isinstance(body.get("outputs"), list):
        items.extend(o for o in body["outputs"] if isinstance(o, dict))
    for cand in body.get("candidates", []) if isinstance(body.get("candidates"), list) else []:
        if isinstance(cand, dict) and isinstance(cand.get("content"), dict):
            parts = cand["content"].get("parts")
            if isinstance(parts, list):
                items.extend(p for p in parts if isinstance(p, dict))

    for item in items:
        if isinstance(item.get("data"), str) and item["data"] and item.get("type") in (None, "audio"):
            mime = str(item.get("mime_type") or item.get("mimeType") or "audio/wav")
            return item["data"], mime
        inline = item.get("inlineData") or item.get("inline_data")
        if isinstance(inline, dict) and isinstance(inline.get("data"), str) and inline["data"]:
            mime = str(inline.get("mimeType") or inline.get("mime_type") or "audio/L16;rate=24000")
            return inline["data"], mime

    raise RuntimeError("Gemini TTS response contained no inline audio data")


def synthesize_with_gemini_model(
    text: str,
    voice_name: str,
    api_key: str,
    out_path: Path,
    model: str = DEFAULT_GEMINI_TTS_MODEL,
    audio_format: str = "opus",
    max_retries: int = 3,
) -> tuple[Path, str]:
    use_interactions = model.startswith("gemini-3.8-")
    if use_interactions:
        url = GEMINI_INTERACTIONS_URL
        payload_obj: dict[str, Any] = {
            "model": model,
            "input": [
                {
                    "type": "user_input",
                    "content": [{"type": "text", "text": text}],
                }
            ],
            "response_format": {"type": "audio"},
            "generation_config": {
                "speech_config": [{"voice": voice_name}],
            },
        }
    else:
        url = (
            f"https://generativelanguage.googleapis.com/v1beta/models/"
            f"{model}:generateContent"
        )
        payload_obj = {
            "contents": [{"parts": [{"text": text}]}],
            "generationConfig": {
                "responseModalities": ["AUDIO"],
                "speechConfig": {
                    "voiceConfig": {
                        "prebuiltVoiceConfig": {
                            "voiceName": voice_name,
                        }
                    }
                },
            },
        }

    payload = json.dumps(payload_obj).encode("utf-8")
    body: dict[str, Any] | None = None
    last_err: Exception | None = None

    for attempt in range(max_retries + 1):
        req = urllib.request.Request(
            url,
            data=payload,
            method="POST",
            headers={
                "Content-Type": "application/json",
                "x-goog-api-key": api_key,
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                body = json.loads(resp.read().decode("utf-8"))
            break
        except urllib.error.HTTPError as err:
            detail = err.read().decode("utf-8", errors="replace")[:300]
            last_err = RuntimeError(f"Gemini TTS HTTP {err.code} ({model}): {detail}")
            print(f"[warn] {last_err}", file=sys.stderr, flush=True)
            if err.code in (401, 403):
                raise last_err from err
            lower_detail = detail.lower()
            if err.code == 429 and ("per day" in lower_detail or "daily" in lower_detail):
                raise last_err from err
            if err.code in (429, 500, 502, 503, 504) and attempt < max_retries:
                retry_after = err.headers.get("Retry-After") if err.headers else None
                delay = float(retry_after) if retry_after and retry_after.isdigit() else (1.5 * (2 ** attempt) + random.uniform(0.1, 0.6))
                time.sleep(min(delay, 12.0))
                continue
            raise last_err from err
        except (urllib.error.URLError, TimeoutError) as err:
            last_err = RuntimeError(f"Gemini TTS network error ({model}): {err}")
            print(f"[warn] {last_err}", file=sys.stderr, flush=True)
            if attempt < max_retries:
                time.sleep(1.5 * (2 ** attempt))
                continue
            raise last_err from err

    if body is None:
        raise last_err or RuntimeError(f"Gemini TTS request failed ({model})")

    b64_data, raw_mime_full = extract_gemini_audio_payload(body)
    raw_audio = base64.b64decode(b64_data)
    raw_mime = raw_mime_full.lower()
    base_mime = raw_mime.split(";")[0].strip()

    if base_mime in {"audio/mpeg", "audio/mp3"}:
        return transcode_audio_bytes(raw_audio, "mp3", out_path, audio_format=audio_format)
    if base_mime in {"audio/ogg", "audio/opus"}:
        if audio_format == "opus":
            target = out_path.with_suffix(".ogg")
            tmp_fd, tmp_name = tempfile.mkstemp(dir=target.parent, suffix=".ogg.tmp")
            os.close(tmp_fd)
            Path(tmp_name).write_bytes(raw_audio)
            os.replace(tmp_name, target)
            return target, "audio/ogg"
        return transcode_audio_bytes(raw_audio, "ogg", out_path, audio_format=audio_format)

    if base_mime in {"audio/l16", "audio/pcm"} and not raw_audio.startswith(b"RIFF"):
        rate_match = re.search(r"rate=(\d+)", raw_mime)
        sample_rate = int(rate_match.group(1)) if rate_match else 24000
        wav_bytes = wrap_pcm16_as_wav(raw_audio, sample_rate=sample_rate)
    else:
        wav_bytes = raw_audio

    return transcode_audio_bytes(wav_bytes, "wav", out_path, audio_format=audio_format)


def synthesize_with_gemini(
    text: str,
    voice_name: str,
    api_key: str,
    out_path: Path,
    model: str = DEFAULT_GEMINI_TTS_MODEL,
    audio_format: str = "opus",
) -> tuple[Path, str]:
    return synthesize_with_gemini_model(
        text,
        voice_name,
        api_key,
        out_path,
        model=model,
        audio_format=audio_format,
    )


def synthesize_with_edge_tts(
    text: str,
    voice_name: str,
    edge_tts_bin: str,
    out_path: Path,
    audio_format: str = "opus",
) -> tuple[Path, str]:
    tmp_fd, tmp_name = tempfile.mkstemp(dir=out_path.parent, suffix=".mp3.tmp")
    os.close(tmp_fd)
    try:
        subprocess.run(
            [
                edge_tts_bin,
                "--voice",
                voice_name,
                "--text",
                text,
                "--write-media",
                tmp_name,
                "--no-progress",
            ],
            check=True,
            capture_output=True,
            text=True,
        )
        mp3_bytes = Path(tmp_name).read_bytes()
        Path(tmp_name).unlink(missing_ok=True)
        return transcode_audio_bytes(mp3_bytes, "mp3", out_path, audio_format=audio_format)
    except Exception:
        Path(tmp_name).unlink(missing_ok=True)
        raise


def load_voice_map(raw_arg: str | None) -> dict[str, Any] | None:
    if not raw_arg:
        return None
    candidate_path = Path(raw_arg)
    if candidate_path.is_file():
        data = json.loads(candidate_path.read_text(encoding="utf-8"))
    else:
        data = json.loads(raw_arg)
    if not isinstance(data, dict):
        raise ValueError("--voice-map must decode to a JSON object")
    return data


def resolve_world_files(world_arg: str, repo_root: Path) -> list[Path]:
    if world_arg.strip().lower() == "all":
        files = sorted((repo_root / "examples").glob("*.lsl"))
        if not files:
            raise FileNotFoundError("No .lsl files found in examples/")
        return files
    target = Path(world_arg)
    if not target.is_absolute():
        target = repo_root / target
    if not target.is_file():
        raise FileNotFoundError(f"LSL world file not found: {target}")
    return [target]


def load_existing_manifest(manifest_path: Path) -> dict[str, Any]:
    if manifest_path.is_file():
        try:
            loaded = json.loads(manifest_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict) and isinstance(loaded.get("clips"), dict):
                return loaded
        except Exception:
            pass
    return {
        "version": 1,
        "generatedAt": "",
        "clips": {},
    }


def save_manifest_atomic(manifest_path: Path, manifest: dict[str, Any]) -> None:
    manifest["generatedAt"] = datetime.now(timezone.utc).isoformat()
    clips = manifest.get("clips")
    if isinstance(clips, dict):
        by_text: dict[str, str] = {}
        for clip_hash in sorted(clips.keys()):
            entry = clips.get(clip_hash)
            if not isinstance(entry, dict):
                continue
            th = str(entry.get("textHash") or "").strip()
            if not th:
                continue
            prev_hash = by_text.get(th)
            if not prev_hash:
                by_text[th] = clip_hash
            else:
                prev_entry = clips.get(prev_hash, {})
                if (
                    isinstance(prev_entry, dict)
                    and prev_entry.get("speaker") == "narrator"
                    and entry.get("speaker") != "narrator"
                ):
                    by_text[th] = clip_hash
        manifest["byTextHash"] = by_text
    tmp_fd, tmp_name = tempfile.mkstemp(dir=manifest_path.parent, suffix=".json.tmp")
    os.close(tmp_fd)
    Path(tmp_name).write_text(
        json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    os.replace(tmp_name, manifest_path)


def ensure_companion_mp3(source_path: Path) -> tuple[Path, str]:
    if source_path.suffix.lower() == ".mp3":
        return source_path, "audio/mpeg"
    mp3_path = source_path.with_suffix(".mp3")
    if mp3_path.is_file() and mp3_path.stat().st_size > 0:
        return mp3_path, "audio/mpeg"
    ffmpeg_bin = resolve_ffmpeg_bin()
    if not ffmpeg_bin:
        raise RuntimeError("ffmpeg is required to transcode companion MP3 audio.")
    tmp_fd, tmp_name = tempfile.mkstemp(
        dir=mp3_path.parent, prefix=f".{mp3_path.stem}.", suffix=".tmp.mp3"
    )
    os.close(tmp_fd)
    try:
        subprocess.run(
            [
                ffmpeg_bin,
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                str(source_path),
                "-c:a",
                "libmp3lame",
                "-b:a",
                "48k",
                "-ar",
                "24000",
                "-ac",
                "1",
                "-f",
                "mp3",
                "-y",
                tmp_name,
            ],
            check=True,
            capture_output=True,
        )
        os.replace(tmp_name, mp3_path)
        return mp3_path, "audio/mpeg"
    except subprocess.CalledProcessError as err:
        Path(tmp_name).unlink(missing_ok=True)
        stderr_txt = (err.stderr or b"").decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"ffmpeg mp3 encode failed ({err.returncode}): {stderr_txt}") from err
    except Exception:
        Path(tmp_name).unlink(missing_ok=True)
        raise


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Generate hash-addressed multi-character neural voice packs from #lang lsl worlds."
    )
    parser.add_argument(
        "--world",
        default="all",
        help="Path to a .lsl file or 'all' for examples/*.lsl (default: all).",
    )
    parser.add_argument(
        "--out-dir",
        default=DEFAULT_OUT_DIR,
        help=f"Output directory for voice-manifest.json and <hash>.<ext> (default: {DEFAULT_OUT_DIR}).",
    )
    parser.add_argument(
        "--provider",
        choices=("auto", "gemini", "edge-tts"),
        default="auto",
        help="TTS provider selection: auto, gemini, or edge-tts (default: auto).",
    )
    parser.add_argument(
        "--format",
        choices=("opus", "mp3"),
        default="opus",
        help="Audio container format: opus (.ogg, 48kHz mono) or mp3 (default: opus).",
    )
    parser.add_argument(
        "--no-companion-mp3",
        dest="companion_mp3",
        action="store_false",
        help="Skip generating companion .mp3 fallback files alongside .ogg Opus clips.",
    )
    parser.set_defaults(companion_mp3=True)
    parser.add_argument(
        "--workers",
        type=int,
        default=4,
        help="Bounded worker threads for synthesis (default: 4).",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=0,
        help="Optional max pending clips to synthesize in this run (0 = all).",
    )
    parser.add_argument(
        "--voice-map",
        default=None,
        help="Optional JSON string or path to JSON file mapping speaker -> voice overrides.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Extract lines and print hash/voice plan without synthesizing audio or writing files.",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)
    repo_root = Path(__file__).resolve().parent.parent
    world_files = resolve_world_files(args.world, repo_root)
    voice_map = load_voice_map(args.voice_map)

    out_dir = Path(args.out_dir)
    if not out_dir.is_absolute():
        out_dir = repo_root / out_dir

    gemini_api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    edge_tts_bin = resolve_edge_tts_bin(repo_root)

    if args.provider == "gemini":
        selected_provider = "gemini"
        if not gemini_api_key and not args.dry_run:
            print("error: --provider gemini requires GEMINI_API_KEY", file=sys.stderr)
            return 2
    elif args.provider == "edge-tts":
        selected_provider = "edge-tts"
        if not edge_tts_bin and not args.dry_run:
            print("error: --provider edge-tts could not locate edge-tts binary", file=sys.stderr)
            return 2
    else:
        if gemini_api_key:
            selected_provider = "gemini"
        elif edge_tts_bin:
            selected_provider = "edge-tts"
        else:
            selected_provider = "edge-tts"
            if not args.dry_run:
                print(
                    "error: neither GEMINI_API_KEY nor edge-tts binary found for --provider auto",
                    file=sys.stderr,
                )
                return 2

    deduped: dict[str, dict[str, Any]] = {}
    for wf in world_files:
        for item in extract_lines_from_lsl(wf):
            clip_hash = compute_voice_clip_hash(item["text"], item["speaker"])
            text_hash = compute_text_only_hash(item["text"])
            profile = resolve_voice_profile(item["speaker"], voice_map)
            if clip_hash not in deduped:
                deduped[clip_hash] = {
                    "hash": clip_hash,
                    "textHash": text_hash,
                    "speaker": item["speaker"],
                    "profile": profile["profile"],
                    "geminiVoice": profile["geminiVoice"],
                    "edgeVoice": profile["edgeVoice"],
                    "text": item["text"],
                    "worlds": [item["world"]],
                    "kinds": [item["kind"]],
                }
            else:
                if item["world"] not in deduped[clip_hash]["worlds"]:
                    deduped[clip_hash]["worlds"].append(item["world"])
                if item["kind"] not in deduped[clip_hash]["kinds"]:
                    deduped[clip_hash]["kinds"].append(item["kind"])

    manifest_path = out_dir / "voice-manifest.json"
    manifest = load_existing_manifest(manifest_path)

    target_ext = ".ogg" if args.format == "opus" else ".mp3"
    existing_count = 0
    cached_items: list[tuple[dict[str, Any], Path]] = []
    pending: list[dict[str, Any]] = []
    for clip_hash, item in deduped.items():
        expected_target = out_dir / f"{clip_hash}{target_ext}"
        existing_entry = manifest["clips"].get(clip_hash)
        existing_file = (
            out_dir / existing_entry["file"]
            if isinstance(existing_entry, dict) and existing_entry.get("file")
            else expected_target
        )
        if (
            existing_file.is_file()
            and existing_file.stat().st_size > 0
            and existing_file.suffix == target_ext
        ):
            existing_count += 1
            cached_items.append((item, existing_file))
        else:
            pending.append(item)

    if args.limit and args.limit > 0:
        pending = pending[: args.limit]

    if args.dry_run:
        summary = {
            "dryRun": True,
            "provider": selected_provider,
            "format": args.format,
            "geminiConfigured": bool(gemini_api_key),
            "edgeTtsBin": edge_tts_bin or None,
            "outDir": str(out_dir),
            "worlds": [wf.name for wf in world_files],
            "totalUniqueClips": len(deduped),
            "alreadySynthesized": existing_count,
            "toSynthesize": len(pending),
            "sampleClips": [
                {
                    "hash": item["hash"],
                    "speaker": item["speaker"],
                    "profile": item["profile"],
                    "voice": (
                        item["geminiVoice"]
                        if selected_provider == "gemini"
                        else item["edgeVoice"]
                    ),
                    "textPreview": item["text"][:80],
                }
                for item in list(deduped.values())[:10]
            ],
        }
        print(json.dumps(summary, indent=2))
        return 0

    out_dir.mkdir(parents=True, exist_ok=True)
    manifest_lock = threading.Lock()
    exhausted_models: set[str] = set()
    provider_counts: dict[str, int] = {}
    synthesized = 0
    completed = 0
    total_pending = len(pending)

    def synthesize_one(item: dict[str, Any]) -> dict[str, Any]:
        clip_hash = item["hash"]
        out_base = out_dir / clip_hash
        used_provider = selected_provider
        used_model = ""
        voice = item["geminiVoice"] if selected_provider == "gemini" else item["edgeVoice"]

        if selected_provider == "gemini":
            last_gemini_err: Exception | None = None
            written_path: Path | None = None
            mime_type = "audio/ogg"
            for model_name in GEMINI_TTS_FALLBACK_CHAIN:
                with manifest_lock:
                    if model_name in exhausted_models:
                        continue
                try:
                    written_path, mime_type = synthesize_with_gemini_model(
                        item["text"],
                        voice,
                        gemini_api_key,
                        out_base,
                        model=model_name,
                        audio_format=args.format,
                    )
                    used_model = model_name
                    break
                except RuntimeError as err:
                    msg = str(err)
                    if "HTTP 401" in msg or "HTTP 403" in msg:
                        raise
                    lower_msg = msg.lower()
                    if "http 429" in lower_msg and ("per day" in lower_msg or "daily" in lower_msg or "quota" in lower_msg):
                        with manifest_lock:
                            exhausted_models.add(model_name)
                    last_gemini_err = err
                    continue

            if written_path is None:
                if edge_tts_bin:
                    used_provider = "edge-tts"
                    used_model = "edge-tts-fallback"
                    voice = item["edgeVoice"]
                    written_path, mime_type = synthesize_with_edge_tts(
                        item["text"],
                        voice,
                        edge_tts_bin,
                        out_base,
                        audio_format=args.format,
                    )
                else:
                    raise last_gemini_err or RuntimeError("All Gemini TTS models failed")
        else:
            written_path, mime_type = synthesize_with_edge_tts(
                item["text"],
                voice,
                edge_tts_bin or "edge-tts",
                out_base,
                audio_format=args.format,
            )
            used_model = "edge-tts"

        entry_out: dict[str, Any] = {
            "hash": clip_hash,
            "textHash": item["textHash"],
            "file": written_path.name,
            "speaker": item["speaker"],
            "profile": item["profile"],
            "voice": voice,
            "provider": used_provider,
            "model": used_model,
            "mimeType": mime_type,
            "byteSize": written_path.stat().st_size,
            "worlds": item["worlds"],
            "textPreview": item["text"][:80],
        }
        if args.format == "opus" and args.companion_mp3 and written_path.suffix.lower() == ".ogg":
            mp3_path, mp3_mime = ensure_companion_mp3(written_path)
            entry_out["mp3File"] = mp3_path.name
            entry_out["mp3MimeType"] = mp3_mime
            entry_out["mp3ByteSize"] = mp3_path.stat().st_size
        return entry_out

    worker_count = max(1, min(args.workers, total_pending or 1))
    if pending:
        with concurrent.futures.ThreadPoolExecutor(max_workers=worker_count) as pool:
            futures = {pool.submit(synthesize_one, item): item for item in pending}
            for fut in concurrent.futures.as_completed(futures):
                entry = fut.result()
                with manifest_lock:
                    manifest["clips"][entry["hash"]] = entry
                    synthesized += 1
                    completed += 1
                    prov_key = f"{entry['provider']}:{entry['model']}"
                    provider_counts[prov_key] = provider_counts.get(prov_key, 0) + 1
                    if completed % 10 == 0 or completed == total_pending:
                        save_manifest_atomic(manifest_path, manifest)
                    print(
                        f"[{completed}/{total_pending}] {entry['hash'][:12]} "
                        f"({entry['speaker']}/{entry['voice']} via {entry['model']}) -> {entry['file']}",
                        flush=True,
                    )

    backfilled_mp3 = 0
    manifest_updated = synthesized > 0
    if args.format == "opus" and args.companion_mp3 and cached_items:
        need_mp3: list[tuple[dict[str, Any], Path]] = []
        for item, ogg_path in cached_items:
            clip_hash = item["hash"]
            cur_entry = manifest["clips"].get(clip_hash)
            if not isinstance(cur_entry, dict):
                cur_entry = {
                    "hash": clip_hash,
                    "file": ogg_path.name,
                    "speaker": item["speaker"],
                    "profile": item["profile"],
                    "voice": item["edgeVoice"],
                    "provider": "cached",
                    "mimeType": "audio/ogg",
                    "byteSize": ogg_path.stat().st_size,
                    "worlds": item["worlds"],
                    "textPreview": item["text"][:80],
                }
                manifest["clips"][clip_hash] = cur_entry
                manifest_updated = True
            if cur_entry.get("textHash") != item["textHash"]:
                cur_entry["textHash"] = item["textHash"]
                manifest_updated = True
            expected_mp3 = ogg_path.with_suffix(".mp3")
            if (
                not expected_mp3.is_file()
                or expected_mp3.stat().st_size == 0
                or cur_entry.get("mp3File") != expected_mp3.name
            ):
                need_mp3.append((item, ogg_path))

        if need_mp3:
            mp3_workers = max(1, min(args.workers, len(need_mp3)))

            def _make_mp3(pair: tuple[dict[str, Any], Path]) -> tuple[str, str, str, int]:
                it, opath = pair
                mp3_p, mp3_m = ensure_companion_mp3(opath)
                return it["hash"], mp3_p.name, mp3_m, mp3_p.stat().st_size

            with concurrent.futures.ThreadPoolExecutor(max_workers=mp3_workers) as pool:
                for chash, mname, mmime, msize in pool.map(_make_mp3, need_mp3):
                    cur_entry = manifest["clips"][chash]
                    cur_entry["mp3File"] = mname
                    cur_entry["mp3MimeType"] = mmime
                    cur_entry["mp3ByteSize"] = msize
                    backfilled_mp3 += 1
            manifest_updated = True

    if args.world.strip().lower() == "all" and not args.limit:
        pruned_clips = {
            k: v for k, v in manifest["clips"].items() if k in deduped
        }
        if len(pruned_clips) != len(manifest["clips"]):
            manifest["clips"] = pruned_clips
            manifest_updated = True

    if not manifest_path.is_file() or manifest_updated:
        save_manifest_atomic(manifest_path, manifest)

    total_bytes = sum(
        int(c.get("byteSize") or 0)
        for c in manifest["clips"].values()
        if isinstance(c, dict)
    )
    total_mp3_bytes = sum(
        int(c.get("mp3ByteSize") or 0)
        for c in manifest["clips"].values()
        if isinstance(c, dict)
    )
    print(
        f"Voice pack ready: {len(deduped)} total clips ({existing_count} cached, {synthesized} synthesized, "
        f"{backfilled_mp3} companion MP3s updated, {total_bytes} opus bytes, {total_mp3_bytes} mp3 bytes, "
        f"providers={json.dumps(provider_counts)}) -> {manifest_path}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
