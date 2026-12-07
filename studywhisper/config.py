"""Local persistent configuration, API credentials, and curated voice catalog."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from pydantic import BaseModel

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
CACHE_DIR = DATA_DIR / "cache"
CLIPS_DIR = CACHE_DIR / "clips"
CHIMES_DIR = CACHE_DIR / "chimes"
ICONS_DIR = CACHE_DIR / "icons"
EXPORTS_DIR = DATA_DIR / "exports"
CONFIG_FILE = DATA_DIR / "config.json"
DB_FILE = DATA_DIR / "library.db"


def ensure_data_dirs() -> None:
    for d in (DATA_DIR, CACHE_DIR, CLIPS_DIR, CHIMES_DIR, ICONS_DIR, EXPORTS_DIR):
        d.mkdir(parents=True, exist_ok=True)


class ProviderCredentials(BaseModel):
    """Locally stored optional cloud TTS credentials & network settings (never shared externally)."""

    gemini_api_key: str = ""
    gemini_model: str = "gemini-2.5-flash-preview-tts"
    azure_speech_key: str = ""
    azure_speech_region: str = "centralindia"
    aws_access_key_id: str = ""
    aws_secret_access_key: str = ""
    aws_region: str = "us-east-1"
    public_base_url: str = ""
    shortcut_token: str = ""
    cookie_secret: str = ""


def load_credentials() -> ProviderCredentials:
    """Load credentials from data/config.json merged with environment variables."""
    ensure_data_dirs()
    raw: dict[str, Any] = {}
    if CONFIG_FILE.exists():
        try:
            raw = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
        except Exception:
            raw = {}

    return ProviderCredentials(
        gemini_api_key=raw.get("gemini_api_key") or os.getenv("GEMINI_API_KEY", ""),
        gemini_model=raw.get("gemini_model") or os.getenv("GEMINI_TTS_MODEL", "gemini-2.5-flash-preview-tts"),
        azure_speech_key=raw.get("azure_speech_key") or os.getenv("AZURE_SPEECH_KEY", ""),
        azure_speech_region=raw.get("azure_speech_region") or os.getenv("AZURE_SPEECH_REGION", "centralindia"),
        aws_access_key_id=raw.get("aws_access_key_id") or os.getenv("AWS_ACCESS_KEY_ID", ""),
        aws_secret_access_key=raw.get("aws_secret_access_key") or os.getenv("AWS_SECRET_ACCESS_KEY", ""),
        aws_region=raw.get("aws_region") or os.getenv("AWS_REGION", "us-east-1"),
        public_base_url=(os.getenv("STUDYWHISPER_PUBLIC_URL") or raw.get("public_base_url") or "").strip().rstrip("/"),
        shortcut_token=(os.getenv("STUDYWHISPER_SHORTCUT_TOKEN") or raw.get("shortcut_token") or "").strip(),
        cookie_secret=(os.getenv("STUDYWHISPER_COOKIE_SECRET") or raw.get("cookie_secret") or "").strip(),
    )


def resolve_phone_base_url(lan_ip: str, port: int) -> str:
    """Return configured public/Tailscale/Cloudflare base URL if set, else local LAN URL."""
    creds = load_credentials()
    custom = (creds.public_base_url or "").strip().rstrip("/")
    if custom:
        return custom
    return f"http://{lan_ip}:{port}"


def save_credentials(updates: dict[str, str]) -> ProviderCredentials:
    """Persist non-masked credential updates locally to data/config.json."""
    ensure_data_dirs()
    current = load_credentials().model_dump()
    for key in current:
        if key in updates and updates[key] is not None:
            val = updates[key].strip()
            # Keep existing secret if UI sent back a masked placeholder
            if "***" in val:
                continue
            if key == "public_base_url":
                val = val.rstrip("/")
            current[key] = val
    CONFIG_FILE.write_text(json.dumps(current, indent=2), encoding="utf-8")
    return ProviderCredentials(**current)


def mask_secret(secret: str) -> str:
    if not secret:
        return ""
    if len(secret) <= 8:
        return "***"
    return f"{secret[:4]}***{secret[-4:]}"


def get_public_provider_status() -> dict[str, Any]:
    """Return provider configuration state with masked secrets safe for UI display."""
    creds = load_credentials()
    return {
        "edge": {
            "name": "Edge Neural TTS (Free)",
            "configured": True,
            "supports_en": True,
            "supports_ne": True,
            "note": "100% Free, no API key needed. Clear native English & Nepali neural voices.",
        },
        "gemini": {
            "name": "Google Gemini TTS",
            "configured": bool(creds.gemini_api_key),
            "supports_en": True,
            "supports_ne": True,
            "masked_key": mask_secret(creds.gemini_api_key),
            "model": creds.gemini_model,
            "note": "Prompt-guided warm, gentle close-to-ear voice in both English & Nepali.",
        },
        "azure": {
            "name": "Microsoft Azure Speech",
            "configured": bool(creds.azure_speech_key and creds.azure_speech_region),
            "supports_en": True,
            "supports_ne": True,
            "masked_key": mask_secret(creds.azure_speech_key),
            "region": creds.azure_speech_region,
            "note": "Official SSML with genuine 'gentle' English style + native Nepali voices (500k free chars/mo).",
        },
        "aws": {
            "name": "Amazon Polly (AWS Credits)",
            "configured": bool(creds.aws_access_key_id and creds.aws_secret_access_key),
            "supports_en": True,
            "supports_ne": False,
            "masked_key": mask_secret(creds.aws_access_key_id),
            "region": creds.aws_region,
            "note": "Ultra-natural Generative/Neural English voices using your AWS credits (auto-pairs with Nepali fallback).",
        },
    }


VOICE_CATALOG: dict[str, dict[str, list[dict[str, str]]]] = {
    "edge": {
        "en": [
            {"id": "en-IN-NeerjaNeural", "label": "Neerja (South Asian English · Familiar & Warm)", "recommended": "true"},
            {"id": "en-US-JennyNeural", "label": "Jenny (US Female · Soft & Clear)"},
            {"id": "en-US-AvaMultilingualNeural", "label": "Ava (Multilingual Female · Smooth)"},
            {"id": "en-US-AriaNeural", "label": "Aria (US Female · Gentle & Expressive)"},
            {"id": "en-GB-SoniaNeural", "label": "Sonia (UK Female · Calm & Crisp)"},
            {"id": "en-US-AndrewMultilingualNeural", "label": "Andrew (Multilingual Male · Calm & Warm)"},
            {"id": "en-IN-PrabhatNeural", "label": "Prabhat (South Asian Male · Clear)"},
        ],
        "ne": [
            {"id": "ne-NP-HemkalaNeural", "label": "हेमकला / Hemkala (Nepali Female · Clear & Calm)", "recommended": "true"},
            {"id": "ne-NP-SagarNeural", "label": "सागर / Sagar (Nepali Male · Warm & Steady)"},
        ],
    },
    "gemini": {
        "en": [
            {"id": "Aoede", "label": "Aoede (Warm, Calm Female)", "recommended": "true"},
            {"id": "Leda", "label": "Leda (Soft, Gentle Female)"},
            {"id": "Kore", "label": "Kore (Clear, Focused Female)"},
            {"id": "Zephyr", "label": "Zephyr (Light, Soothing Female)"},
            {"id": "Charon", "label": "Charon (Calm, Deep Male)"},
            {"id": "Enceladus", "label": "Enceladus (Warm, Gentle Male)"},
        ],
        "ne": [
            {"id": "Aoede", "label": "Aoede (Warm, Calm · Bilingual EN+NE)", "recommended": "true"},
            {"id": "Leda", "label": "Leda (Soft, Gentle · Bilingual EN+NE)"},
            {"id": "Kore", "label": "Kore (Clear, Focused · Bilingual EN+NE)"},
            {"id": "Charon", "label": "Charon (Calm Male · Bilingual EN+NE)"},
        ],
    },
    "azure": {
        "en": [
            {"id": "en-IN-NeerjaNeural", "label": "Neerja (South Asian Female · Clear & Warm)", "recommended": "true"},
            {"id": "en-US-JennyNeural", "label": "Jenny (US Female · Native Gentle SSML)"},
            {"id": "en-US-AriaNeural", "label": "Aria (US Female · Empathetic/Gentle SSML)"},
            {"id": "en-US-DavisNeural", "label": "Davis (US Male · Calm/Gentle SSML)"},
        ],
        "ne": [
            {"id": "ne-NP-HemkalaNeural", "label": "हेमकला / Hemkala (Nepali Female)", "recommended": "true"},
            {"id": "ne-NP-SagarNeural", "label": "सागर / Sagar (Nepali Male)"},
        ],
    },
    "aws": {
        "en": [
            {"id": "Kajal", "label": "Kajal (South Asian Female · Neural Clear)", "recommended": "true"},
            {"id": "Ruth", "label": "Ruth (US Female · Generative Soft & Natural)"},
            {"id": "Danielle", "label": "Danielle (US Female · Generative Warm)"},
            {"id": "Joanna", "label": "Joanna (US Female · Neural Crisp)"},
            {"id": "Matthew", "label": "Matthew (US Male · Generative Calm)"},
            {"id": "Stephen", "label": "Stephen (US Male · Generative Gentle)"},
        ],
        "ne": [],
    },
}


def default_voice_for(provider: str, lang: str) -> str:
    voices = VOICE_CATALOG.get(provider, {}).get(lang, [])
    if voices:
        return voices[0]["id"]
    return "en-IN-NeerjaNeural" if lang == "en" else "ne-NP-HemkalaNeural"
