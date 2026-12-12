
import json
import os
import random
import re
import time
from pathlib import Path

import requests

# ==========================================
# CONFIGURATION
# ==========================================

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

is_instrumental = VOCAL == "Instrumental"

output_dir = Path("projects") / PROJECT_ID
output_dir.mkdir(parents=True, exist_ok=True)

# ==========================================
# SONG MODE INSTRUCTIONS
# ==========================================

if is_instrumental:
    mode_instructions = """
    THIS IS AN INSTRUMENTAL-ONLY PROJECT.

    Do not write lyrics.
    Do not include singing, vocals, backing vocals,
    spoken words, or vocal samples.

    Create a detailed instrumental composition plan.

    Include:
    - Main melody
    - Chord progression
    - Bass arrangement
    - Drums and percussion
    - Instruments and sound selection
    - Musical transitions
    - Intro, verses, chorus sections where appropriate
    - Outro and ending
    - Production and mixing direction

    The ACE-Step music-generation prompt must explicitly
    request instrumental music with absolutely no vocals.
    """
else:
    mode_instructions = """
    THIS IS A VOCAL SONG PROJECT.

    Write complete, original English lyrics.

    Use appropriate song sections:
    [Intro], [Verse 1], [Pre-Chorus], [Chorus],
    [Verse 2], [Pre-Chorus], [Chorus],
    [Bridge], [Final Chorus], [Outro].

    Describe the vocal style, delivery, harmonies,
    and emotional performance.

    The ACE-Step music-generation prompt must describe
    the requested vocal arrangement.
    """

# ==========================================
# GEMINI PROMPT
# ==========================================

prompt = f"""
You are the professional production team
of Humble Music Studio.

Create an original song production package.

Song title: {SONG_TITLE}
Genre: {GENRE}
Vocal arrangement: {VOCAL}
Target length: {DURATION}
Mood: {MOOD}
Additional instructions: {NOTES or "None"}

{mode_instructions}

Write everything in English.

Include:

1. SONG CONCEPT
Explain the story, theme, and emotion.

2. SONG CONTENT
For vocal songs, provide complete original lyrics.
For instrumental songs, provide a detailed
instrumental arrangement plan instead.

3. COMPOSITION PLAN
Include BPM, key suggestion, melody, chords,
instruments, rhythm, and arrangement.

4. VOCAL DIRECTION
For vocal songs, describe voice type, delivery,
harmonies, and emotional performance.

For instrumental songs, explicitly state:
NO VOCALS, NO SINGING, NO SPOKEN WORDS.

5. ACE-STEP MUSIC GENERATION PROMPT
Write a detailed ready-to-use music-generation prompt.

Include genre, mood, instruments, tempo,
arrangement, production quality, and vocal requirements.

For instrumental projects, explicitly request
instrumental-only generation without vocals.

Do not imitate real artists.

6. QUALITY CHECKLIST
List what to check when listening.

All lyrics and concepts must be original.
Return the complete package in readable Markdown.
"""

# ==========================================
# GEMINI API
# ==========================================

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

print("==========================================")
print("HUMBLE AI MUSIC STUDIO")
print("==========================================")

print("Music Director: Assigning the song project...")

if is_instrumental:
    print("Composer: Planning instrumental composition...")
else:
    print("Songwriter: Writing original lyrics...")

print("Composer: Preparing the composition plan...")
print("Music Producer: Preparing the generation prompt...")

print("Project mode:", "INSTRUMENTAL" if is_instrumental else "VOCAL SONG")

# ==========================================
# RETRY SYSTEM
# ==========================================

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

        print(
            f"Connection problem. "
            f"Retrying in {delay:.1f} seconds..."
        )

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

# ==========================================
# READ GEMINI RESPONSE
# ==========================================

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

# ==========================================
# SAVE SONG PACKAGE
# ==========================================

package_path = output_dir / "song_package.md"

package_path.write_text(
    result + "\n",
    encoding="utf-8"
)

# ==========================================
# APPROVAL STATUS
# ==========================================

if is_instrumental:
    approval_required = "composition"
    project_status = "Awaiting composition approval"
else:
    approval_required = "lyrics"
    project_status = "Awaiting lyrics approval"

metadata = {
    "project_id": PROJECT_ID,
    "song_title": SONG_TITLE,
    "genre": GENRE,
    "vocal": VOCAL,
    "instrumental": is_instrumental,
    "duration": DURATION,
    "mood": MOOD,
    "approval_required": approval_required,
    "status": project_status,
    "audio_file": None,
    "created_by": "Humble Music Employees"
}

metadata_path = output_dir / "metadata.json"

metadata_path.write_text(
    json.dumps(metadata, indent=2, ensure_ascii=False) + "\n",
    encoding="utf-8"
)

# ==========================================
# COMPLETION
# ==========================================

print("==========================================")
print("SONG PROJECT CREATED SUCCESSFULLY")
print("==========================================")

print("Project ID:", PROJECT_ID)
print("Song title:", SONG_TITLE)
print("Mode:", "Instrumental" if is_instrumental else "Vocal Song")
print("Approval required:", approval_required)
print("Status:", project_status)

print("Song package:", package_path)
print("Metadata:", metadata_path)

print("==========================================")
print("No audio has been generated yet.")
print("Human approval is required before ACE-Step.")
print("==========================================")
