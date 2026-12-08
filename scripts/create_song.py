
import json
import os
import re
import time
from pathlib import Path

import requests

API_KEY = os.environ.get("GEMINI_API_KEY", "").strip()
MODEL = "gemini-3.8-flash"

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
    raise ValueError("Invalid project ID. Use 2-40 letters, numbers, _ or -.")

output_dir = Path("projects") / PROJECT_ID
output_dir.mkdir(parents=True, exist_ok=True)

prompt = f"""
You are the professional production team of Humble Music Studio.

Create an original song production package using these requirements:

Song title: {SONG_TITLE}
Genre: {GENRE}
Vocal arrangement: {VOCAL}
Target length: {DURATION}
Mood: {MOOD}
Additional instructions: {NOTES or "None"}

Write the package in English.

Include these sections:

1. SONG CONCEPT
Explain the story, theme, and emotional direction.

2. COMPLETE ORIGINAL LYRICS
Write a complete song with clearly labeled sections:
[Intro], [Verse 1], [Pre-Chorus], [Chorus], [Verse 2],
[Pre-Chorus], [Chorus], [Bridge], [Final Chorus], [Outro].

Adapt the structure naturally to the requested genre.
For instrumental songs, provide arrangement notes instead of lyrics.

3. COMPOSITION PLAN
Describe tempo (BPM), key suggestion, melody, chord mood,
instruments, rhythm, and arrangement.

4. VOCAL DIRECTION
Describe the requested vocal type, delivery, harmonies,
and emotional performance. For duets, assign male and female parts.

5. GEMINI CREATE MUSIC PROMPT
Write one detailed, ready-to-paste prompt for Gemini's
Create music feature. Include genre, mood, instruments,
tempo, vocal type, arrangement, and production quality.
Do not ask Gemini to imitate a real artist.

6. QUALITY CHECKLIST
List what to check when listening to the generated song.

All lyrics and concepts must be original.
Do not copy existing songs or lyrics.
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

response = requests.post(
    url,
    params={"key": API_KEY},
    json=payload,
    timeout=180
)

if response.status_code != 200:
    raise RuntimeError(
        f"Gemini API error {response.status_code}: {response.text[:1500]}"
    )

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

print(f"Song package saved successfully: {output_dir}")
print("Status: Awaiting Gemini music generation.")
