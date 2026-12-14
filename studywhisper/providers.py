"""Multi-provider async TTS adapters: Edge (Free), Gemini, Azure Speech, and AWS Polly."""

from __future__ import annotations

import asyncio
import html
import tempfile
import time
from pathlib import Path
from typing import Any

import edge_tts
import httpx

from .audio import pcm_bytes_to_wav
from .config import ProviderCredentials, default_voice_for
from .models import Language, ProviderName

AZURE_GENTLE_VOICES = {
    "en-US-JennyNeural",
    "en-US-AriaNeural",
    "en-US-DavisNeural",
    "en-US-SaraNeural",
    "en-US-JaneNeural",
}

AWS_GENERATIVE_VOICES = {"Ruth", "Danielle", "Matthew", "Stephen"}


class EdgeFailoverCircuit:
    """Circuit breaker with 5-minute cooldown for Edge TTS cloud auto-failover."""

    def __init__(self, cooldown_sec: float = 300.0, threshold: int = 1) -> None:
        self.cooldown_sec = cooldown_sec
        self.threshold = max(1, int(threshold))
        self._tripped_until: float = 0.0
        self._last_error: str = ""
        self._recent_failures: int = 0

    @property
    def is_open(self) -> bool:
        return time.monotonic() < self._tripped_until

    @property
    def last_error(self) -> str:
        return self._last_error

    def trip(self, reason: str = "") -> None:
        self._recent_failures += 1
        self._tripped_until = time.monotonic() + self.cooldown_sec
        self._last_error = reason

    def reset(self) -> None:
        self._tripped_until = 0.0
        self._last_error = ""
        self._recent_failures = 0

    def status(self) -> dict[str, Any]:
        remaining = max(0.0, self._tripped_until - time.monotonic())
        open_now = remaining > 0.0
        return {
            "is_open": open_now,
            "cooldown_remaining_sec": round(remaining, 1),
            "recent_failures": self._recent_failures if open_now else 0,
            "threshold": self.threshold,
            "cooldown_sec": float(self.cooldown_sec),
        }


edge_failover_circuit = EdgeFailoverCircuit(cooldown_sec=300.0, threshold=1)


def get_failover_circuit_status() -> dict[str, Any]:
    """Return current Edge TTS failover circuit-breaker status."""
    return edge_failover_circuit.status()


def reset_failover_circuit() -> dict[str, Any]:
    """Reset the Edge TTS failover circuit breaker immediately and return its status."""
    edge_failover_circuit.reset()
    return edge_failover_circuit.status()


def get_failover_candidates(lang: Language, creds: ProviderCredentials) -> list[ProviderName]:
    """Return configured cloud failover providers in priority order for `lang`.

    - English: aws -> azure -> gemini
    - Nepali:  azure -> gemini
    """
    candidates: list[ProviderName] = []
    if lang == "en":
        if creds.aws_access_key_id and creds.aws_secret_access_key:
            candidates.append("aws")
        if creds.azure_speech_key and creds.azure_speech_region:
            candidates.append("azure")
        if creds.gemini_api_key:
            candidates.append("gemini")
    else:
        if creds.azure_speech_key and creds.azure_speech_region:
            candidates.append("azure")
        if creds.gemini_api_key:
            candidates.append("gemini")
    return candidates


async def synthesize_raw_clip(
    text: str,
    lang: Language,
    provider: ProviderName,
    voice: str,
    rate_scale: float,
    is_cue: bool,
    creds: ProviderCredentials,
    out_dir: Path,
) -> Path:
    """Synthesize a single language-pure text span using the selected TTS provider.

    Returns path to the raw audio file (MP3 or WAV) inside `out_dir`.
    """
    clean = text.strip()
    if not clean:
        raise ValueError("Cannot synthesize empty text.")

    effective_voice = voice or default_voice_for(provider, lang)

    last_err: Exception | None = None
    for attempt in range(3):
        try:
            if provider == "edge":
                return await _synth_edge(clean, effective_voice, rate_scale, is_cue, out_dir)
            elif provider == "gemini":
                return await _synth_gemini(clean, lang, effective_voice, rate_scale, is_cue, creds, out_dir)
            elif provider == "azure":
                return await _synth_azure(clean, lang, effective_voice, rate_scale, is_cue, creds, out_dir)
            elif provider == "aws":
                return await _synth_aws(clean, lang, effective_voice, rate_scale, creds, out_dir)
            else:
                raise ValueError(f"Unsupported TTS provider: {provider}")
        except Exception as exc:
            last_err = exc
            # Don't retry auth/configuration/rate-limit errors (allows immediate failover)
            msg = str(exc).lower()
            if any(
                k in msg
                for k in ("api key", "not configured", "401", "403", "429", "rate limit", "unauthorized", "invalid")
            ):
                raise
            if attempt < 2:
                await asyncio.sleep(0.6 * (attempt + 1))

    raise RuntimeError(f"TTS synthesis failed via {provider}: {last_err}") from last_err


async def _synth_edge(
    text: str,
    voice: str,
    rate_scale: float,
    is_cue: bool,
    out_dir: Path,
) -> Path:
    """100% Free Microsoft Edge Neural TTS."""
    pct = int(round((rate_scale - 1.0) * 100))
    pct = max(-35, min(35, pct))
    rate_str = f"{pct:+d}%"
    # Slight -2Hz warmth on dictation voices creates a calmer close-to-ear tone
    pitch_str = "+0Hz" if is_cue else "-2Hz"

    out_path = out_dir / "raw_edge.mp3"
    comm = edge_tts.Communicate(text=text, voice=voice, rate=rate_str, pitch=pitch_str)
    await comm.save(str(out_path))
    if not out_path.exists() or out_path.stat().st_size < 100:
        raise RuntimeError("Edge TTS returned empty audio.")
    return out_path


GEMINI_TTS_API_VERSION = "v1beta"
DEFAULT_GEMINI_TTS_MODEL = "gemini-2.5-flash-preview-tts"


def build_gemini_tts_request_options(
    voice: str,
    model: str = DEFAULT_GEMINI_TTS_MODEL,
) -> tuple[str, Any, Any]:
    """Build valid google-genai v1beta HttpOptions and GenerateContentConfig for Gemini TTS.

    google-genai >= 3.x defaults to API version `v1`, where `speechConfig` is rejected with
    `400 INVALID_ARGUMENT: Unknown name "speechConfig"`. Pinning `v1beta` keeps native audio
    modality + prebuilt voice synthesis working reliably.
    """
    from google.genai import types

    eff_model = (model or "").strip() or DEFAULT_GEMINI_TTS_MODEL
    http_options = types.HttpOptions(api_version=GEMINI_TTS_API_VERSION)
    config = types.GenerateContentConfig(
        response_modalities=["AUDIO"],
        speech_config=types.SpeechConfig(
            voice_config=types.VoiceConfig(
                prebuilt_voice_config=types.PrebuiltVoiceConfig(
                    voice_name=(voice or "").strip() or "Aoede"
                )
            )
        ),
    )
    return eff_model, http_options, config


async def _synth_gemini(
    text: str,
    lang: Language,
    voice: str,
    rate_scale: float,
    is_cue: bool,
    creds: ProviderCredentials,
    out_dir: Path,
) -> Path:
    """Google Gemini TTS with prompt-guided soft, calm, close-to-ear tone for EN & NE."""
    if not creds.gemini_api_key:
        raise ValueError("Gemini API key is not configured. Add it in Settings or switch to Free Edge TTS.")

    from google import genai

    pace_desc = "brisk yet soft" if is_cue else ("slow and unhurried" if rate_scale < 0.94 else "steady and calm")
    lang_label = "Nepali" if lang == "ne" else "English"
    prompt = (
        f"Speak in a soft, gentle, calm, close-to-ear {lang_label} study dictation voice "
        f"({pace_desc}, crystal clear articulation, no breathy whisper). "
        f"Read ONLY the exact text below verbatim:\n{text}"
    )

    eff_model, http_options, gen_config = build_gemini_tts_request_options(
        voice=voice or "Aoede",
        model=creds.gemini_model or DEFAULT_GEMINI_TTS_MODEL,
    )

    def _call() -> bytes:
        client = genai.Client(api_key=creds.gemini_api_key, http_options=http_options)
        response = client.models.generate_content(
            model=eff_model,
            contents=prompt,
            config=gen_config,
        )
        for cand in response.candidates or []:
            if not cand.content:
                continue
            for part in cand.content.parts or []:
                if part.inline_data and part.inline_data.data:
                    return bytes(part.inline_data.data)
        raise RuntimeError("Gemini TTS returned no audio payload.")

    raw_bytes = await asyncio.to_thread(_call)
    # Gemini returns either raw 24kHz PCM or a WAV container
    out_wav = out_dir / "raw_gemini.wav"
    if raw_bytes[:4] == b"RIFF":
        out_wav.write_bytes(raw_bytes)
    else:
        pcm_bytes_to_wav(raw_bytes, out_wav, sample_rate=24000)
    return out_wav


async def _synth_azure(
    text: str,
    lang: Language,
    voice: str,
    rate_scale: float,
    is_cue: bool,
    creds: ProviderCredentials,
    out_dir: Path,
) -> Path:
    """Microsoft Azure AI Speech REST SSML synthesis with gentle style support."""
    if not creds.azure_speech_key or not creds.azure_speech_region:
        raise ValueError("Azure Speech key/region is not configured. Add it in Settings or switch to Free Edge TTS.")

    xml_lang = "ne-NP" if lang == "ne" else "en-US"
    if voice.startswith("en-IN"):
        xml_lang = "en-IN"
    elif voice.startswith("en-GB"):
        xml_lang = "en-GB"

    pct = int(round((rate_scale - 1.0) * 100))
    pct = max(-35, min(35, pct))
    escaped = html.escape(text)

    inner = f'<prosody rate="{pct:+d}%" pitch="-2%">{escaped}</prosody>'
    if voice in AZURE_GENTLE_VOICES and not is_cue:
        inner = f'<mstts:express-as style="gentle" styledegree="1.3">{inner}</mstts:express-as>'

    ssml = (
        f'<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" '
        f'xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="{xml_lang}">'
        f'<voice name="{voice}">{inner}</voice>'
        f"</speak>"
    )

    url = f"https://{creds.azure_speech_region}.tts.speech.microsoft.com/cognitiveservices/v1"
    headers = {
        "Ocp-Apim-Subscription-Key": creds.azure_speech_key,
        "Content-Type": "application/ssml+xml",
        "X-Microsoft-OutputFormat": "audio-24khz-96kbitrate-mono-mp3",
        "User-Agent": "StudyWhisper/1.0",
    }

    async with httpx.AsyncClient(timeout=30.0) as client:
        resp = await client.post(url, content=ssml.encode("utf-8"), headers=headers)
        if resp.status_code != 200:
            raise RuntimeError(f"Azure Speech HTTP {resp.status_code}: {resp.text[:250]}")
        out_path = out_dir / "raw_azure.mp3"
        out_path.write_bytes(resp.content)
        return out_path


async def _synth_aws(
    text: str,
    lang: Language,
    voice: str,
    rate_scale: float,
    creds: ProviderCredentials,
    out_dir: Path,
) -> Path:
    """Amazon Polly (Generative / Neural) for English using user's AWS credits."""
    if not creds.aws_access_key_id or not creds.aws_secret_access_key:
        raise ValueError("AWS credentials are not configured. Add them in Settings or switch to Free Edge TTS.")
    if lang == "ne":
        raise ValueError("Amazon Polly does not natively support Nepali; route Nepali spans via fallback provider.")

    import boto3

    def _call() -> bytes:
        polly = boto3.client(
            "polly",
            aws_access_key_id=creds.aws_access_key_id,
            aws_secret_access_key=creds.aws_secret_access_key,
            region_name=creds.aws_region or "us-east-1",
        )
        # Prefer generative engine for supported voices, falling back cleanly to neural
        engine = "generative" if voice in AWS_GENERATIVE_VOICES else "neural"
        try:
            if engine == "generative":
                res = polly.synthesize_speech(
                    Engine="generative",
                    OutputFormat="mp3",
                    SampleRate="24000",
                    Text=text,
                    TextType="text",
                    VoiceId=voice,
                )
            else:
                pct = max(70, min(130, int(round(rate_scale * 100))))
                ssml = f'<speak><prosody rate="{pct}%">{html.escape(text)}</prosody></speak>'
                res = polly.synthesize_speech(
                    Engine="neural",
                    OutputFormat="mp3",
                    SampleRate="24000",
                    Text=ssml,
                    TextType="ssml",
                    VoiceId=voice,
                )
        except Exception:
            # Fallback to neural if generative isn't available in the chosen AWS region
            pct = max(70, min(130, int(round(rate_scale * 100))))
            ssml = f'<speak><prosody rate="{pct}%">{html.escape(text)}</prosody></speak>'
            res = polly.synthesize_speech(
                Engine="neural",
                OutputFormat="mp3",
                SampleRate="24000",
                Text=ssml,
                TextType="ssml",
                VoiceId=voice,
            )
        stream = res.get("AudioStream")
        if not stream:
            raise RuntimeError("AWS Polly returned empty AudioStream.")
        return stream.read()

    audio_bytes = await asyncio.to_thread(_call)
    out_path = out_dir / "raw_aws.mp3"
    out_path.write_bytes(audio_bytes)
    return out_path
