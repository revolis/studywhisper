"""Launcher for StudyWhisper local studio & phone-accessible Wi-Fi server."""

from __future__ import annotations

import argparse
import uvicorn

from studywhisper.server import get_lan_ip


def main() -> None:
    parser = argparse.ArgumentParser(description="Start StudyWhisper Bilingual Study Dictation Server")
    parser.add_argument("--host", default="0.0.0.0", help="Host interface (0.0.0.0 allows phone on Wi-Fi)")
    parser.add_argument("--port", type=int, default=8765, help="Server port (default: 8765)")
    args = parser.parse_args()

    lan_ip = get_lan_ip()
    print("\n" + "=" * 60)
    print("  StudyWhisper — Bilingual English & Nepali Dictation Studio")
    print("=" * 60)
    print(f"  Laptop / PC : http://localhost:{args.port}")
    print(f"  Phone (WiFi): http://{lan_ip}:{args.port}")
    print("=" * 60 + "\n")

    uvicorn.run("studywhisper.server:app", host=args.host, port=args.port, reload=False)


if __name__ == "__main__":
    main()
