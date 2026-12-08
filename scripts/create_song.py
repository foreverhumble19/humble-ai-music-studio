
import json
import os
import random
import re
import time
from pathlib import Path

import requests

API_KEY = os.environ.get("GEMINI_API_KEY", "").strip()
MODEL = "gemini-3.5-flash-lite"

PROJECT_ID = os.environ["PROJECT_ID"].strip()
SONG_TITLE = os.environ["SONG_TITLE"].strip()
GENRE = os.environ["GENRE"]
VOCAL = os.environ["VOCAL"]
DURATION = os.environ["DURATION"]
MOOD = os.environ["MOOD"]
NOTES = os.environ.get("NOTES", "").strip()

if not API_KEY:
    raise RuntimeError("GEMINI_API_KEY is missing.")

if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{1,39}", PROJECT_ID):
    raise ValueError("Invalid project ID.")

output_dir = Path("projects") / PROJECT_ID
output_dir.mkdir(parents=True, exist_ok=True)

prompt = f"""
You are the professional production team of Humble Music Studio.

Create an original song production package.

Song title: {SONG_TITLE}
Genre: {GENRE}
Vocal arrangement: {VOCAL}
Target length: {DURATION}
Mood: {MOOD}
Additional instructions: {NOTES or "None"}

Write everything in English.

Include:

1. SONG CONCEPT
Explain the story, theme, and emotion.

2. COMPLETE ORIGINAL LYRICS
Use appropriate sections:
[Intro], [Verse 1], [Pre-Chorus], [Chorus],
[Verse 2], [Pre-Chorus], [Chorus],
[Bridge], [Final Chorus], [Outro].

For instrumental songs, provide arrangement notes instead.

3. COMPOSITION PLAN
Include BPM, key suggestion, melody, chords,
instruments, rhythm, and arrangement.

4. VOCAL DIRECTION
Describe voice type, delivery, harmonies,
and emotional performance.

5. GEMINI CREATE MUSIC PROMPT
Write a detailed ready-to-paste music-generation prompt.
Include genre, mood, instruments, tempo, vocals,
arrangement, and production quality.
Do not imitate real artists.

6. QUALITY CHECKLIST
List what to check when listening.

All lyrics and concepts must be original.
Return the complete package in readable Markdown.
"""

url = (
    "https://generativelanguage.googleapis.com/v1beta/"
    f"models/{MODEL}:generateContent"
)

payload = {
    "contents": [
        {
            "role": "user",
            "parts": [{"text": prompt}]
        }
    ],
    "generationConfig": {
        "temperature": 0.8,
        "maxOutputTokens": 8192
    }
}

print("Music Director: Assigning the song project...")
print("Songwriter: Writing original lyrics...")
print("Composer: Preparing the composition plan...")
print("Music Producer: Preparing the generation prompt...")

# Retry temporary server and rate-limit errors.
retry_codes = {408, 429, 500, 502, 503, 504}
response = None

for attempt in range(5):
    try:
        response = requests.post(
            url,
            params={"key": API_KEY},
            json=payload,
            timeout=180
        )

    except requests.RequestException as error:
        if attempt == 4:
            raise RuntimeError(
                f"Gemini connection failed after 5 attempts: {error}"
            ) from error

        delay = (2 ** attempt) + random.uniform(0, 1)
        print(f"Connection problem. Retrying in {delay:.1f} seconds...")
        time.sleep(delay)
        continue

    if response.status_code == 200:
        break

    if response.status_code in retry_codes and attempt < 4:
        delay = (2 ** attempt) + random.uniform(0, 1)
        print(
            f"Gemini returned HTTP {response.status_code}. "
            f"Retry {attempt + 1}/4 in {delay:.1f} seconds..."
        )
        time.sleep(delay)
        continue

    raise RuntimeError(
        f"Gemini API error {response.status_code}: "
        f"{response.text[:1500]}"
    )

if response is None or response.status_code != 200:
    raise RuntimeError("Gemini could not complete the request.")

data = response.json()
candidates = data.get("candidates", [])

if not candidates:
    raise RuntimeError("Gemini returned no song package.")

parts = candidates[0].get("content", {}).get("parts", [])

result = "\n".join(
    part.get("text", "")
    for part in parts
    if part.get("text")
).strip()

if not result:
    raise RuntimeError("Gemini returned an empty song package.")

(output_dir / "song_package.md").write_text(
    result + "\n",
    encoding="utf-8"
)

metadata = {
    "project_id": PROJECT_ID,
    "song_title": SONG_TITLE,
    "genre": GENRE,
    "vocal": VOCAL,
    "duration": DURATION,
    "mood": MOOD,
    "status": "Song package created - awaiting music generation",
    "audio_file": None,
    "created_by": "Humble Music Employees"
}

(output_dir / "metadata.json").write_text(
    json.dumps(metadata, indent=2, ensure_ascii=False) + "\n",
    encoding="utf-8"
)

print("Song package saved successfully:", output_dir)
print("Status: Awaiting Gemini music generation.")
