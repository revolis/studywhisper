# StudyWhisper — Bilingual English & Nepali Study Dictation Studio

A gentle, close-to-ear **Eyes-Free Study Dictation Engine** designed for writing past-year exam Q&As on paper while listening through earphones—supporting **English and Nepali**, smart 3–5 word phrase chunking, handwriting-aware dynamic pauses, bilingual structural cues, hands-free & tap-to-advance controls, and offline MP3 export.

## Quick Start

Double-click **`start_studywhisper.bat`** or run from terminal:

```powershell
.\.venv\Scripts\python.exe run.py
```

Then open:
- **On your PC:** `http://localhost:8765`
- **On your Phone (same Wi-Fi):** Scan the QR code inside the **3. Offline MP3 & Phone** tab!

## Key Features

- **AI Paste Pre-Cleaner:** Automatically strips chatbot citations (`[1]`, `[2]`), markdown clutter, and detects exam marks (`[3 Marks]`, `[४ अङ्क]`, `3+5+7=15`, `(४+६=१०)`).
- **Bilingual Q&A Parser:** Recognizes `Q1 / प्रश्न १`, `Ans / उत्तर`, numbered headings, explicit bullets (`a, b, c`, `1, 2, 3`, `क, ख, ग`, `-`), and AI-copied `Title: Body` subpoints—plus switches voices seamlessly for inline English terms inside Nepali answers like `(Personal Selling)`.
- **3 Study Modes + Soft Auto-Repeat:**
  - *Understand First + Dictate* (reads full sentence calmly first → dictates in 4–5 word chunks with writing pauses)
  - *Direct Chunking* (faster note-taking)
  - *Listen-Only Revision*
  - Optional *Soft Auto-Repeat* of each chunk at gentler volume.
- **Handwriting-Aware Dynamic Pauses:** Automatically scales pause time by character length and Devanagari complexity, with live speed adjustment (`0.5x`–`2.0x`) AND *Tap / Spacebar-to-Advance* mode.
- **4 Pluggable TTS Engines:**
  - **Microsoft Edge Neural (100% Free, Zero API Keys)** — English + native Nepali (`Hemkala`, `Sagar`)
  - **Google Gemini TTS** — Prompt-guided gentle close-to-ear tone in English & Nepali
  - **Microsoft Azure AI Speech** — Official SSML with native `gentle` style in English + Nepali
  - **Amazon Polly (Use AWS Credits)** — Generative/Neural English (`Ruth`, `Danielle`, `Kajal`, etc.) automatically paired with your chosen Nepali fallback engine.
- **Gentle Near-Ear Mastering:** Soft harmonic wooden chimes + warm anti-fatigue EQ filter (softens piercing sibilance while keeping English & Nepali consonants crystal clear—no blurry ASMR whisper).
- **Offline MP3 Export:** Bakes the entire Q&A dictation into a tagged MP3 file ready to save onto your phone.

## Running Tests

```powershell
.\.venv\Scripts\python.exe -m pytest -v
```
