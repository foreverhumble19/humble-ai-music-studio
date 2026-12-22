
import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path

from gradio_client import Client
from google.oauth2 import service_account
from googleapiclient.discovery import build
from googleapiclient.http import MediaFileUpload


# ============================================================
# CONFIGURATION
# ============================================================

ROOT = Path(__file__).resolve().parents[1]
PROJECT_ID = os.environ["PROJECT_ID"]

SPACE_URL = "https://ace-music-ace-step-v1-5.hf.space"

if not re.fullmatch(r"[A-Za-z0-9_-]+", PROJECT_ID):
    raise ValueError("Invalid project ID.")

PROJECT_DIR = ROOT / "projects" / PROJECT_ID
METADATA_FILE = PROJECT_DIR / "metadata.json"
PACKAGE_FILE = PROJECT_DIR / "song_package.md"

if not METADATA_FILE.exists() or not PACKAGE_FILE.exists():
    raise FileNotFoundError("Project metadata or song package is missing.")

metadata = json.loads(METADATA_FILE.read_text(encoding="utf-8"))
package = PACKAGE_FILE.read_text(encoding="utf-8")

if metadata.get("project_id") != PROJECT_ID:
    raise RuntimeError("Project ID does not match metadata.")

if metadata.get("status") != "Approved for generation":
    raise RuntimeError(
        "Generation blocked: project has not been approved. "
        f"Current status: {metadata.get('status')}"
    )


# ============================================================
# READ SONG PACKAGE
# ============================================================

def extract_section(text, start_pattern, end_pattern):
    match = re.search(
        start_pattern + r"(.*?)" + end_pattern,
        text,
        re.IGNORECASE | re.DOTALL
    )

    if not match:
        raise ValueError(
            f"Could not find song package section: {start_pattern}"
        )

    return match.group(1).strip()


lyrics_section = extract_section(
    package,
    r"##\s*2\.\s*SONG CONTENT.*?\n",
    r"##\s*3\."
)

instrumental = bool(metadata.get("instrumental", False))

if instrumental:
    lyrics = ""
else:
    lyrics_section = re.sub(
        r"^\s*\*\*LYRICS\*\*\s*",
        "",
        lyrics_section,
        flags=re.IGNORECASE
    )
    lyrics = lyrics_section.strip()

    if not lyrics:
        raise ValueError("Vocal project has no lyrics.")


prompt_section = extract_section(
    package,
    r"##\s*5\.\s*ACE-STEP MUSIC GENERATION PROMPT\s*\n",
    r"##\s*6\."
)

prompt_lines = []

for line in prompt_section.splitlines():
    line = re.sub(r"^\s*>\s?", "", line).strip()

    if line:
        prompt_lines.append(line)

music_prompt = "\n".join(prompt_lines)

if not music_prompt:
    raise ValueError("ACE-Step music prompt is empty.")


# ============================================================
# SONG SETTINGS
# ============================================================

def find_number(pattern, default):
    match = re.search(pattern, package, re.IGNORECASE)
    return int(match.group(1)) if match else default


bpm = metadata.get("bpm")

if not isinstance(bpm, (int, float)):
    bpm = find_number(r"\*\*BPM:\*\*\s*(\d+)", 120)

if bpm == 120:
    bpm_match = re.search(r"\b(\d{2,3})\s*BPM\b", package, re.IGNORECASE)
    if bpm_match:
        bpm = int(bpm_match.group(1))


key_match = re.search(
    r"\*\*Key(?:\s+Signature)?:\*\*\s*([A-Ga-g][#b]?\s*(?:major|minor)?)",
    package,
    re.IGNORECASE
)
key_signature = key_match.group(1).strip() if key_match else ""

time_match = re.search(
    r"\*\*Time Signature:\*\*\s*(2|3|4)",
    package,
    re.IGNORECASE
)
time_signature = time_match.group(1) if time_match else ""


duration_setting = str(metadata.get("duration", "Standard")).lower()

if duration_setting == "short":
    audio_duration = 90
else:
    audio_duration = 180


vocal = str(metadata.get("vocal", "Female")).lower()

if instrumental:
    vocal_description = "Instrumental music, no vocals"
    vocal_language = "unknown"
    instrument_category = "synth"
    instrument_group = [
        "synth",
        "strings",
        "percussion",
        "keyboard",
        "bass",
        "drums"
    ]
else:
    vocal_description = f"{vocal} vocal performance"
    vocal_language = "en"
    instrument_category = "vocals"
    instrument_group = ["vocals", "backing_vocals"]


song_description = (
    f"Create the song '{metadata.get('song_title', PROJECT_ID)}'. "
    f"Genre: {metadata.get('genre', 'Pop')}. "
    f"Mood: {metadata.get('mood', 'Emotional and catchy')}. "
    f"Performance: {vocal_description}. "
    f"Tempo: {bpm} BPM."
)


# ============================================================
# CONNECT TO ACE-STEP
# ============================================================

print("Connecting to ACE-Step...")

client = Client(
    SPACE_URL,
    token=os.environ["HF_TOKEN"]
)

print("Connected to ACE-Step.")
print("Preparing the 49 generation inputs...")


# ============================================================
# LIVE GENERATION WRAPPER
# EXACT ORDER FROM THE INSPECTED API
# ============================================================

generation_inputs = [
    # 0 - 9: Model, mode, description, prompt, lyrics
    "acestep-v15-xl-turbo",       # 0 selected_model
    "custom",                     # 1 generation_mode
    song_description,             # 2 simple_query_input
    vocal_language,               # 3 simple_vocal_language
    music_prompt,                 # 4 param_4: Prompt
    lyrics,                       # 5 param_5: Lyrics
    float(bpm),                   # 6 param_6: BPM
    key_signature,                # 7 param_7: Key Signature
    time_signature,               # 8 param_8: Time Signature
    vocal_language,               # 9 param_9: Vocal Language

    # 10 - 20: Generation controls
    8,                            # 10 DiT Inference Steps
    7.0,                          # 11 parameter_156
    True,                         # 12 Random Seed
    "-1",                         # 13 Seed
    None,                         # 14 Reference Audio
    float(audio_duration),        # 15 Audio Duration
    1,                            # 16 Batch Size (one version)
    None,                         # 17 Source Audio
    "",                           # 18 Audio Codes
    0.0,                          # 19 Start seconds
    -1.0,                         # 20 End seconds

    # 21 - 30: Advanced generation controls
    "Fill the audio semantic mask based on the given conditions:",
    1.0,                          # 22 parameter_138
    "text2music",                 # 23 task
    False,                        # 24 parameter_157
    0.0,                          # 25 parameter_158
    1.0,                          # 26 parameter_159
    3.0,                          # 27 Shift
    "ode",                        # 28 Inference Method
    "",                           # 29 Custom Timesteps
    "mp3",                        # 30 Audio Format

    # 31 - 36: Language model settings
    0.85,                         # 31 LM Temperature
    True,                         # 32 Thinking
    2.0,                          # 33 LM CFG Scale
    0,                            # 34 LM Top-K
    0.9,                          # 35 LM Top-P
    "NO USER INPUT",              # 36 LM Negative Prompt

    # 37 - 43: Additional checkboxes
    True,                         # 37 parameter_160
    True,                         # 38 parameter_161
    True,                         # 39 parameter_162
    False,                        # 40 parameter_163
    True,                         # 41 parameter_164
    False,                        # 42 Get Scores
    False,                        # 43 Get LRC

    # 44 - 48: Final controls
    0.5,                          # 44 parameter_166
    8.0,                          # 45 parameter_165
    instrument_category,          # 46 parameter_154
    instrument_group,              # 47 parameter_155
    False                         # 48 parameter_167
]

if len(generation_inputs) != 49:
    raise RuntimeError(
        f"Incorrect input count: {len(generation_inputs)} instead of 49."
    )


# ============================================================
# GENERATE MUSIC
# ============================================================

print("Starting ACE-Step music generation...")
print("Song:", metadata.get("song_title", PROJECT_ID))
print("Genre:", metadata.get("genre"))
print("Vocal:", metadata.get("vocal"))
print("Duration target:", audio_duration, "seconds")
print("Batch size: 1")

result = client.predict(
    *generation_inputs,
    api_name="/generation_wrapper"
)

print("ACE-Step generation request completed.")


# ============================================================
# EXTRACT GENERATED MP3
# ============================================================

def get_file_path(file_data):
    if file_data is None:
        return None

    if isinstance(file_data, str):
        return file_data

    if isinstance(file_data, dict):
        return file_data.get("path")

    path = getattr(file_data, "path", None)

    if path:
        return path

    return None


if not isinstance(result, (list, tuple)) or len(result) < 9:
    raise RuntimeError(
        "Unexpected ACE-Step output structure: " + repr(result)
    )

# Output 0 is Generated Music Sample 1.
audio_path = get_file_path(result[0])

# Output 8 is All Generated Files (Download).
if not audio_path and result[8]:
    first_file = result[8][0]
    audio_path = get_file_path(first_file)

if not audio_path:
    raise RuntimeError(
        "ACE-Step returned no generated audio file. "
        "Generation status: " + str(result[10])
    )

mp3_path = Path(audio_path)

if not mp3_path.exists():
    raise FileNotFoundError(
        f"Generated audio file does not exist: {mp3_path}"
    )

if mp3_path.stat().st_size == 0:
    raise RuntimeError("Generated MP3 is empty.")

print("Generated audio found:", mp3_path.name)
print("File size:", mp3_path.stat().st_size, "bytes")


# ============================================================
# CONNECT TO GOOGLE DRIVE
# ============================================================

print("Connecting to Google Drive...")

service_account_json = json.loads(
    os.environ["GOOGLE_SERVICE_ACCOUNT_JSON"]
)

credentials = service_account.Credentials.from_service_account_info(
    service_account_json,
    scopes=["https://www.googleapis.com/auth/drive"]
)

drive = build(
    "drive",
    "v3",
    credentials=credentials,
    cache_discovery=False
)

parent_id = os.environ["GOOGLE_DRIVE_FOLDER_ID"]

folder_name = "Instrumentals" if instrumental else "Songs"


# ============================================================
# FIND OR CREATE PRIVATE DESTINATION FOLDER
# ============================================================

query = (
    f"name = '{folder_name}' "
    f"and '{parent_id}' in parents "
    "and mimeType = 'application/vnd.google-apps.folder' "
    "and trashed = false"
)

folders = drive.files().list(
    q=query,
    fields="files(id,name)"
).execute().get("files", [])

if folders:
    destination_id = folders[0]["id"]
    print("Using existing folder:", folder_name)
else:
    folder = drive.files().create(
        body={
            "name": folder_name,
            "mimeType": "application/vnd.google-apps.folder",
            "parents": [parent_id]
        },
        fields="id"
    ).execute()

    destination_id = folder["id"]
    print("Created folder:", folder_name)


# ============================================================
# UPLOAD MP3 PRIVATELY
# ============================================================

safe_title = re.sub(
    r"[^A-Za-z0-9_-]+",
    "_",
    metadata.get("song_title", PROJECT_ID)
).strip("_")

mp3_name = f"{safe_title}_{PROJECT_ID}.mp3"

print("Uploading MP3 to private Google Drive folder...")

# Make uploads idempotent: reuse the existing song file when this workflow is
# retried or dispatched more than once for the same project.
escaped_name = mp3_name.replace("\\", "\\\\").replace("'", "\\'")
existing_files = drive.files().list(
    q=(
        f"name = '{escaped_name}' "
        f"and '{destination_id}' in parents "
        "and mimeType != 'application/vnd.google-apps.folder' "
        "and trashed = false"
    ),
    pageSize=10,
    orderBy="createdTime",
    fields="files(id,name,webViewLink)"
).execute().get("files", [])

media = MediaFileUpload(
    str(mp3_path),
    mimetype="audio/mpeg",
    resumable=True
)

if existing_files:
    # Keep one canonical file and update its contents rather than creating
    # another same-named MP3. If old duplicates already exist, leave them
    # untouched for manual review instead of deleting user files.
    canonical = existing_files[0]
    uploaded_file = drive.files().update(
        fileId=canonical["id"],
        media_body=media,
        fields="id,name,webViewLink"
    ).execute()
    print("Updated existing Google Drive MP3:", uploaded_file["name"])
else:
    uploaded_file = drive.files().create(
        body={
            "name": mp3_name,
            "parents": [destination_id]
        },
        media_body=media,
        fields="id,name,webViewLink"
    ).execute()
    print("Created Google Drive MP3:", uploaded_file["name"])

print("Google Drive upload successful.")


# ============================================================
# UPDATE PROJECT METADATA AFTER SUCCESSFUL UPLOAD
# ============================================================

metadata["status"] = "Generated"
metadata["audio_file"] = mp3_name
metadata["audio_drive_file_id"] = uploaded_file["id"]
metadata["audio_drive_web_view_link"] = uploaded_file.get("webViewLink")
metadata["generated_at"] = datetime.now(timezone.utc).isoformat()
metadata["generation_model"] = "acestep-v15-xl-turbo"
metadata["generation_batch_size"] = 1
metadata["generation_duration_target_seconds"] = audio_duration

METADATA_FILE.write_text(
    json.dumps(metadata, indent=2, ensure_ascii=False),
    encoding="utf-8"
)


# ============================================================
# SUCCESS
# ============================================================

print("")
print("=========================================")
print("       SONG GENERATION COMPLETE")
print("=========================================")
print("Project:", PROJECT_ID)
print("Song:", metadata.get("song_title"))
print("MP3:", mp3_name)
print("Drive folder:", folder_name)
print("Drive file ID:", uploaded_file["id"])
print("Status: Generated")
print("=========================================")
