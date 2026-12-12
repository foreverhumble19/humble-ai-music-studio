
import json
import os
import re
from pathlib import Path

from gradio_client import Client


# =========================================
# 1. PROJECT CONFIGURATION
# =========================================

ROOT = Path(__file__).resolve().parents[1]
PROJECT_ID = os.environ["PROJECT_ID"]

if not re.fullmatch(r"[A-Za-z0-9_-]+", PROJECT_ID):
    raise ValueError("Invalid project ID.")

PROJECT_DIR = ROOT / "projects" / PROJECT_ID

METADATA_FILE = PROJECT_DIR / "metadata.json"
PACKAGE_FILE = PROJECT_DIR / "song_package.md"

SPACE_URL = "https://ace-music-ace-step-v1-5.hf.space"


# =========================================
# 2. VERIFY PROJECT FILES
# =========================================

if not METADATA_FILE.exists():
    raise FileNotFoundError("metadata.json is missing.")

if not PACKAGE_FILE.exists():
    raise FileNotFoundError("song_package.md is missing.")

metadata = json.loads(
    METADATA_FILE.read_text(encoding="utf-8")
)

package = PACKAGE_FILE.read_text(encoding="utf-8")

if metadata.get("project_id") != PROJECT_ID:
    raise RuntimeError("Project ID does not match metadata.")

if metadata.get("status") != "Approved for generation":
    raise RuntimeError(
        "Generation blocked. Project has not been approved. "
        f"Current status: {metadata.get('status')}"
    )

print("Project:", PROJECT_ID)
print("Song:", metadata.get("song_title"))
print("Genre:", metadata.get("genre"))
print("Vocal:", metadata.get("vocal"))
print("Instrumental:", metadata.get("instrumental"))
print("=========================================")


# =========================================
# 3. CONNECT TO ACE-STEP
# =========================================

print("Connecting to ACE-Step...")

client = Client(
    SPACE_URL,
    token=os.environ["HF_TOKEN"]
)

print("Connected successfully.")


# =========================================
# 4. INSPECT LIVE API
# =========================================

print("\nInspecting ACE-Step API...")

api_info = client.view_api(
    return_format="dict",
    print_info=False
)

named_endpoints = api_info.get("named_endpoints", {})

if "/generation_wrapper" not in named_endpoints:
    print("\nAvailable endpoints:")

    for endpoint_name in named_endpoints:
        print(endpoint_name)

    raise RuntimeError(
        "The /generation_wrapper endpoint was not found."
    )

endpoint = named_endpoints["/generation_wrapper"]

parameters = endpoint.get("parameters", [])

print("\n")
print("=========================================")
print("ACE-STEP INPUT SCHEMA")
print("=========================================")

for index, parameter in enumerate(parameters):

    print("\nINPUT NUMBER:", index)

    print(
        "LABEL:",
        parameter.get("label")
    )

    print(
        "COMPONENT:",
        parameter.get("component")
    )

    print(
        "TYPE:",
        parameter.get("python_type")
    )

    print(
        "EXAMPLE:",
        parameter.get("example_input")
    )

    print(
        "DESCRIPTION:",
        parameter.get("description")
    )

    print(
        "OPTIONS:",
        parameter.get("choices")
    )

    print("-----------------------------------------")


# =========================================
# 5. SHOW OUTPUT INFORMATION
# =========================================

print("\n")
print("=========================================")
print("ACE-STEP OUTPUT SCHEMA")
print("=========================================")

for index, output in enumerate(endpoint.get("returns", [])):

    print("\nOUTPUT NUMBER:", index)

    print(
        "LABEL:",
        output.get("label")
    )

    print(
        "TYPE:",
        output.get("type")
    )

    print(
        "COMPONENT:",
        output.get("component")
    )

    print("-----------------------------------------")


# =========================================
# 6. STOP BEFORE GENERATION
# =========================================

print("\n=========================================")
print("API INSPECTION COMPLETE")
print("=========================================")

print("Project:", PROJECT_ID)
print("No music was generated.")
print("No Google Drive files were uploaded.")
print("No project metadata was changed.")

raise SystemExit(
    "Diagnostic completed successfully. "
    "Use the printed schema to configure generation."
)
