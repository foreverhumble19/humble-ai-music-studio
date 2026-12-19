#!/usr/bin/env python3
"""GitHub-controlled ACE-Step worker for a mounted Google Colab Drive."""
import base64, json, os, re, time
from datetime import datetime, timezone
from pathlib import Path

import requests
from gradio_client import Client

REPO = os.environ.get("GITHUB_REPOSITORY", "foreverhumble19/humble-ai-music-studio")
BRANCH = os.environ.get("GITHUB_BRANCH", "main")
TOKEN = os.environ["GITHUB_TOKEN"]
API = f"https://api.github.com/repos/{REPO}"
HEADERS = {"Authorization": f"Bearer {TOKEN}", "Accept": "application/vnd.github+json",
           "X-GitHub-Api-Version": "2022-11-28"}
DRIVE_ROOT = Path("/content/drive/MyDrive/Humble AI Music Studio")
SONGS_DIR = DRIVE_ROOT / "Songs"
INSTRUMENTALS_DIR = DRIVE_ROOT / "Instrumentals"
ACE_URL = os.environ.get("ACE_STEP_URL", "http://127.0.0.1:7860")
POLL_SECONDS = int(os.environ.get("POLL_SECONDS", "30"))

def api(method, path, **kwargs):
    response = requests.request(method, API + path, headers=HEADERS, timeout=45, **kwargs)
    response.raise_for_status()
    return response.json() if response.content else {}

def read_file(path):
    data = api("GET", f"/contents/{path}?ref={BRANCH}")
    return base64.b64decode(data["content"]).decode("utf-8"), data["sha"]

def write_file(path, content, message, sha=None):
    payload = {"message": message, "content": base64.b64encode(content.encode()).decode(), "branch": BRANCH}
    if sha:
        payload["sha"] = sha
    return api("PUT", f"/contents/{path}", json=payload)

def update_status(state, detail=""):
    payload = {"state": state, "detail": detail, "updated_at": datetime.now(timezone.utc).isoformat(),
               "worker": "colab-ace-step-1.5", "gpu": "Colab GPU (runtime-dependent)"}
    try:
        old, sha = read_file("worker-status.json")
    except requests.HTTPError as exc:
        if exc.response is None or exc.response.status_code != 404:
            raise
        sha = None
    write_file("worker-status.json", json.dumps(payload, indent=2), f"Worker status: {state}", sha)

def get_approved_projects():
    tree = api("GET", f"/git/trees/{BRANCH}?recursive=1").get("tree", [])
    metadata_paths = [item["path"] for item in tree
                      if item.get("type") == "blob" and re.fullmatch(r"projects/[^/]+/metadata\.json", item["path"])]
    for path in metadata_paths:
        try:
            raw, sha = read_file(path)
            meta = json.loads(raw)
            if meta.get("status") == "Approved for generation":
                yield path, sha, meta
        except Exception as exc:
            print(f"Skipping {path}: {exc}")

def extract_section(text, start_pattern, end_pattern):
    match = re.search(start_pattern + r"(.*?)" + end_pattern, text, re.I | re.S)
    if not match:
        raise ValueError(f"Missing song package section: {start_pattern}")
    return match.group(1).strip()

def file_path(value):
    if isinstance(value, str):
        return value
    if isinstance(value, dict):
        return value.get("path") or value.get("name")
    return getattr(value, "path", None)

def generate_one(project_path, metadata_sha, metadata):
    project_id = metadata["project_id"]
    if not re.fullmatch(r"[A-Za-z0-9_-]+", project_id):
        raise ValueError("Invalid project ID.")
    package_path = f"projects/{project_id}/song_package.md"
    package, _ = read_file(package_path)
    instrumental = bool(metadata.get("instrumental")) or str(metadata.get("vocal", "")).lower() == "instrumental"
    lyrics_section = extract_section(package, r"##\s*2\.\s*SONG CONTENT.*?\n", r"##\s*3\.")
    lyrics = "" if instrumental else re.sub(r"^\s*\*\*LYRICS\*\*\s*", "", lyrics_section, flags=re.I).strip()
    if not instrumental and not lyrics:
        raise ValueError("Approved vocal project has no lyrics.")
    prompt_section = extract_section(package, r"##\s*5\.\s*ACE-STEP MUSIC GENERATION PROMPT\s*\n", r"##\s*6\.")
    prompt = "\n".join(re.sub(r"^\s*>\s?", "", line).strip() for line in prompt_section.splitlines() if line.strip())
    if not prompt:
        raise ValueError("ACE-Step prompt is empty.")

    genre = str(metadata.get("genre", "Pop"))
    vocal = str(metadata.get("vocal", "Male")).strip().lower()
    if not instrumental and ("k-pop" in genre.lower() or "kpop" in genre.lower()):
        selected_vocal = {
            "male": "male lead vocals only",
            "female": "female lead vocals only",
            "male and female duet": "a male and female vocal duet",
            "duet": "a male and female vocal duet",
        }.get(vocal, vocal + " vocal performance")
        prompt += (
            "\\n\\nK-POP VOCAL AND MELODY DIRECTION: "
            "Create a polished contemporary K-pop idol-group track, not generic pop. "
            "Use " + selected_vocal + " and do not change the selected lead-vocal gender. "
            "Write a clear, cohesive and memorable topline with deliberate melodic phrasing, "
            "rhythmic hooks and a strong singable chorus. Build contrast between the verse, "
            "rising pre-chorus, explosive melodic chorus, bridge and final chorus. "
            "Use expressive, controlled, rhythmically tight pop singing; avoid flat spoken "
            "delivery, random wandering melody, awkward syllable stress and excessive vocal runs. "
            "Add tasteful layered chorus vocals, harmonies, doubles, backing responses and ad-libs "
            "where they support the hook. Keep the lead vocal clear and forward. "
            "Use a tight modern K-pop groove, punchy drums and bass, polished synth textures, "
            "dynamic builds and clean transitions. Preserve the supplied lyrics exactly."
        )

    bpm = metadata.get("bpm", 120)
    if not isinstance(bpm, (int, float)):
        bpm = 120
    duration = 90 if str(metadata.get("duration", "Standard")).lower() == "short" else 180
    vocal = str(metadata.get("vocal", "Female")).lower()
    language = "unknown" if instrumental else "en"
    category = "synth" if instrumental else "vocals"
    instruments = ["synth", "strings", "percussion", "keyboard", "bass", "drums"] if instrumental else ["vocals", "backing_vocals"]
    description = (f"Create the song '{metadata.get('song_title', project_id)}'. Genre: {metadata.get('genre', 'Pop')}. "
                   f"Mood: {metadata.get('mood', 'Emotional')}. Performance: "
                   f"{'Instrumental music, no vocals' if instrumental else vocal + ' vocal performance'}. Tempo: {bpm} BPM.")

    # This argument layout mirrors the repository's inspected 49-input ACE-Step wrapper.
    inputs = [
        "acestep-v15-xl-turbo", "custom", description, language, prompt, lyrics, float(bpm), "", "", language,
        8, 7.0, True, "-1", None, float(duration), 1, None, "", 0.0, -1.0,
        "Fill the audio semantic mask based on the given conditions:", 1.0, "text2music", False, 0.0, 1.0,
        3.0, "ode", "", "mp3", 0.85, True, 2.0, 0, 0.9, "NO USER INPUT",
        True, True, True, False, True, False, False, 0.5, 8.0, category, instruments, False
    ]
    if len(inputs) != 49:
        raise RuntimeError(f"Expected 49 ACE-Step inputs; got {len(inputs)}")

    print(f"Connecting to local ACE-Step at {ACE_URL}")
    client = Client(ACE_URL)
    print(f"Generating: {metadata.get('song_title', project_id)}")
    result = client.predict(*inputs, api_name="/generation_wrapper")
    audio = file_path(result[0]) if isinstance(result, (list, tuple)) and result else None
    if not audio and isinstance(result, (list, tuple)) and len(result) > 8 and result[8]:
        audio = file_path(result[8][0])
    if not audio or not Path(audio).is_file() or Path(audio).stat().st_size == 0:
        raise RuntimeError("ACE-Step returned no usable audio file. Inspect the local ACE-Step output schema/log.")

    target_dir = INSTRUMENTALS_DIR if instrumental else SONGS_DIR
    target_dir.mkdir(parents=True, exist_ok=True)
    safe_title = re.sub(r"[^A-Za-z0-9_-]+", "_", metadata.get("song_title", project_id)).strip("_") or project_id
    target = target_dir / f"{safe_title}_{project_id}.mp3"
    import shutil
    shutil.copy2(audio, target)

    metadata["status"] = "Generated"
    metadata["audio_file"] = target.name
    metadata["audio_drive_path"] = str(target)
    metadata["generated_at"] = datetime.now(timezone.utc).isoformat()
    metadata["generation_model"] = "ACE-Step 1.5 (Colab worker)"
    metadata["generation_batch_size"] = 1
    metadata["generation_duration_target_seconds"] = duration
    write_file(f"projects/{project_id}/metadata.json", json.dumps(metadata, indent=2, ensure_ascii=False),
               f"Save generated song metadata: {project_id}", metadata_sha)
    print(f"Saved MP3: {target}")

def main():
    if not (DRIVE_ROOT / "Songs").exists():
        raise RuntimeError("Google Drive folders are missing. Run the Colab launcher first.")
    update_status("online", "Worker connected; checking GitHub queue.")
    print(f"Worker online. Polling {REPO} every {POLL_SECONDS}s. Stop with the notebook stop button.")
    while True:
        try:
            projects = list(get_approved_projects())
            if projects:
                path, sha, metadata = projects[0]
                project_id = metadata.get("project_id", Path(path).parent.name)
                update_status("busy", f"Generating {metadata.get('song_title', project_id)}")
                metadata["status"] = "Processing"
                metadata["generation_started_at"] = datetime.now(timezone.utc).isoformat()
                processing_commit = write_file(path, json.dumps(metadata, indent=2, ensure_ascii=False),
                                               f"Claim generation job: {project_id}", sha)
                try:
                    generate_one(path, processing_commit["content"]["sha"], metadata)
                    update_status("online", f"Completed {project_id}; checking for more approved songs.")
                except Exception as exc:
                    print(f"Generation failed for {project_id}: {type(exc).__name__}: {exc}")
                    metadata["status"] = "Generation failed"
                    metadata["generation_error"] = f"{type(exc).__name__}: {exc}"[:1500]
                    metadata["generation_failed_at"] = datetime.now(timezone.utc).isoformat()
                    try:
                        latest, latest_sha = read_file(path)
                        write_file(path, json.dumps(metadata, indent=2, ensure_ascii=False),
                                   f"Mark generation failed: {project_id}", latest_sha)
                    except Exception as save_exc:
                        print(f"Could not save failure status: {save_exc}")
                    update_status("error", f"{project_id}: {type(exc).__name__}: {exc}")
                    time.sleep(POLL_SECONDS)
                    update_status("online", "Returned to queue polling. Failed jobs require manual re-approval.")
            else:
                time.sleep(POLL_SECONDS)
        except KeyboardInterrupt:
            update_status("offline", "Worker stopped by user.")
            print("Worker stopped.")
            return
        except Exception as exc:
            print(f"Queue error: {type(exc).__name__}: {exc}")
            try:
                update_status("error", f"Queue error: {type(exc).__name__}: {exc}")
            except Exception as status_exc:
                print(f"Could not update worker status: {status_exc}")
            time.sleep(POLL_SECONDS)

if __name__ == "__main__":
    main()
