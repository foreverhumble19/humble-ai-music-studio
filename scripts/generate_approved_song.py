
import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path

from gradio_client import Client
from google.oauth2 import service_account
from googleapiclient.discovery import build
from googleapiclient.http import MediaFileUpload


ROOT = Path(__file__).resolve().parents[1]
PROJECT_ID = os.environ["PROJECT_ID"]

if not re.fullmatch(r"[A-Za-z0-9_-]+", PROJECT_ID):
    raise ValueError("Invalid project ID.")

PROJECT_DIR = ROOT / "projects" / PROJECT_ID
METADATA_FILE = PROJECT_DIR / "metadata.json"
PACKAGE_FILE = PROJECT_DIR / "song_package.md"

SPACE_URL = "https://ace-music-ace-step-v1-5.hf.space"
MODEL = "acestep-v15-xl-turbo"


# -----------------------------------------
# 1. CHECK PROJECT AND APPROVAL
# -----------------------------------------

if not METADATA_FILE.exists() or not PACKAGE_FILE.exists():
    raise FileNotFoundError("Project files are missing.")

metadata = json.loads(
    METADATA_FILE.read_text(encoding="utf-8")
)

package = PACKAGE_FILE.read_text(encoding="utf-8")

if metadata.get("project_id") != PROJECT_ID:
    raise RuntimeError("Project ID does not match metadata.")

if metadata.get("status") != "Approved for generation":
    raise RuntimeError(
        "Generation blocked. Project approval is required. "
        f"Current status: {metadata.get('status')}"
    )

instrumental = metadata.get("instrumental", False)


# -----------------------------------------
# 2. EXTRACT SONG CONTENT
# -----------------------------------------

def extract_section(text, start_pattern, end_pattern):
    match = re.search(
        start_pattern + r"(.*?)" + end_pattern,
        text,
        re.IGNORECASE | re.DOTALL
    )

    if not match:
        raise ValueError(
            f"Missing song package section: {start_pattern}"
        )

    return match.group(1).strip()


lyrics_section = extract_section(
    package,
    r"##\s*2\.\s*SONG CONTENT.*?\n",
    r"##\s*3\."
)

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


# -----------------------------------------
# 3. EXTRACT ACE-STEP PROMPT
# -----------------------------------------

prompt_section = extract_section(
    package,
    r"##\s*5\.\s*ACE-STEP MUSIC GENERATION PROMPT\s*\n",
    r"##\s*6\."
)

caption_lines = []

for line in prompt_section.splitlines():
    line = re.sub(r"^\s*>\s?", "", line)
    line = line.strip()

    if line:
        caption_lines.append(line)

caption = "\n".join(caption_lines)

if not caption:
    raise ValueError("ACE-Step prompt is empty.")

if not instrumental and not lyrics:
    raise ValueError("Vocal project has no lyrics.")


# -----------------------------------------
# 4. EXTRACT BPM
# -----------------------------------------

bpm_match = re.search(
    r"\*\*BPM:\*\*\s*(\d+)",
    package,
    re.IGNORECASE
)

if not bpm_match:
    bpm_match = re.search(
        r"\b(\d{2,3})\s*BPM\b",
        package,
        re.IGNORECASE
    )

bpm = int(bpm_match.group(1)) if bpm_match else 120


print("Project:", PROJECT_ID)
print("Instrumental:", instrumental)
print("BPM:", bpm)
print("Selected model:", MODEL)
print("Connecting to ACE-Step...")


# -----------------------------------------
# 5. CONNECT TO HUGGING FACE
# -----------------------------------------

client = Client(
    SPACE_URL,
    token=os.environ["HF_TOKEN"]
)


# -----------------------------------------
# 6. GENERATE MUSIC
# -----------------------------------------

result = client.predict(
    MODEL,
    caption,
    lyrics,
    bpm,
    "",
    "4",
    "en",
    8,
    7.0,
    True,
    "-1",
    None,
    40,
    1,
    None,
    None,
    0,
    -1,
    "Fill the audio semantic mask based on the given conditions:",
    1.0,
    0.0,
    False,
    False,
    0.0,
    1.0,
    3.0,
    "ode",
    "euler",
    0.0,
    0.0,
    True,
    "double",
    0.02,
    0.06,
    "haar",
    "",
    "mp3",
    "192k",
    48000,
    0.85,
    True,
    2.0,
    0,
    0.9,
    "NO USER INPUT",
    True,
    False,
    True,
    False,
    True,
    False,
    False,
    0.5,
    1,
    None,
    [],
    True,
    -1.0,
    0.0,
    0.0,
    0.0,
    1.0,
    "balanced",
    0.5,
    0.0,
    "",
    False,
    None,
    None,
    0.0,
    1.0,
    1,
    False,
    api_name="/generation_wrapper"
)


# -----------------------------------------
# 7. VERIFY GENERATED AUDIO
# -----------------------------------------

try:
    mp3_path = result[8][0]
except (IndexError, TypeError):
    raise RuntimeError(
        "Unexpected ACE-Step result structure: "
        + repr(result)
    )

mp3_path = Path(mp3_path)

if not mp3_path.exists():
    raise FileNotFoundError(
        f"Generated MP3 not found: {mp3_path}"
    )

print("MP3 generated:", mp3_path)


# -----------------------------------------
# 8. CONNECT TO GOOGLE DRIVE
# -----------------------------------------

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

folder_name = (
    "Instrumentals" if instrumental else "Songs"
)


# -----------------------------------------
# 9. FIND OR CREATE DESTINATION FOLDER
# -----------------------------------------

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


# -----------------------------------------
# 10. UPLOAD PRIVATE MP3
# -----------------------------------------

safe_title = re.sub(
    r"[^A-Za-z0-9_-]+",
    "_",
    metadata.get("song_title", PROJECT_ID)
).strip("_")

mp3_name = f"{safe_title}_{PROJECT_ID}.mp3"

uploaded_file = drive.files().create(
    body={
        "name": mp3_name,
        "parents": [destination_id]
    },
    media_body=MediaFileUpload(
        str(mp3_path),
        mimetype="audio/mpeg",
        resumable=True
    ),
    fields="id,name,webViewLink"
).execute()


# -----------------------------------------
# 11. UPDATE PROJECT METADATA
# -----------------------------------------

metadata["status"] = "Generated"
metadata["audio_file"] = mp3_name
metadata["audio_drive_file_id"] = uploaded_file["id"]
metadata["generated_at"] = datetime.now(
    timezone.utc
).isoformat()

METADATA_FILE.write_text(
    json.dumps(
        metadata,
        indent=2,
        ensure_ascii=False
    ),
    encoding="utf-8"
)


# -----------------------------------------
# 12. COMPLETION
# -----------------------------------------

print("===================================")
print("SONG GENERATION COMPLETE")
print("Project:", PROJECT_ID)
print("MP3:", mp3_name)
print("Drive folder:", folder_name)
print("Drive file ID:", uploaded_file["id"])
print("===================================")
