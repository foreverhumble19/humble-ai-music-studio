#!/usr/bin/env python3
"""Create an automatic queue-draining version of the existing Kaggle Worker #2 notebook."""
import json
import os
import sys
import pathlib
import re
import subprocess
import tempfile
import time

KERNEL_ID = "jihangaming/nova-music-studio-worker-2"
IDLE_EXIT_SECONDS = int(os.environ.get("NOVA_IDLE_EXIT_SECONDS", "300"))
POLL_SECONDS = int(os.environ.get("NOVA_POLL_SECONDS", "30"))
RUN_TIMEOUT_SECONDS = int(os.environ.get("NOVA_KAGGLE_TIMEOUT_SECONDS", "21600"))


def run(command, cwd=None):
    print("+", " ".join(command), flush=True)
    subprocess.run(command, cwd=cwd, check=True)



def refuse_duplicate_kaggle_launch():
    """Allow a new version only after Kaggle reports a terminal session state."""
    # Kaggle defines CANCEL_ACKNOWLEDGED as the completed cancellation state.
    terminal_statuses = {"COMPLETE", "ERROR", "CANCELLED", "CANCELED", "CANCEL_ACKNOWLEDGED", "NEW_SCRIPT"}
    deadline = time.monotonic() + 300
    while True:
        command = ["kaggle", "kernels", "status", KERNEL_ID]
        print("+", " ".join(command), "(duplicate-launch safety check)", flush=True)
        result = subprocess.run(command, text=True, capture_output=True)
        output = (result.stdout or "") + "\n" + (result.stderr or "")
        print(output.strip(), flush=True)
        if result.returncode != 0:
            raise RuntimeError("Could not verify Kaggle Worker #2 status; refusing to submit another version.")
        match = re.search(r"KernelWorkerStatus\.([A-Z_]+)", output)
        if not match:
            raise RuntimeError("Kaggle returned an unrecognized status; refusing to submit another version.")
        status = match.group(1)
        if status in terminal_statuses:
            print(f"Kaggle Worker #2 status is {status}; launch is permitted.", flush=True)
            return
        if status not in {"CANCEL_REQUESTED", "QUEUED", "RUNNING"}:
            raise RuntimeError(
                f"Kaggle Worker #2 returned unexpected status {status}; refusing to submit another version."
            )
        if time.monotonic() >= deadline:
            raise RuntimeError(
                f"Kaggle Worker #2 is still {status} after waiting 5 minutes. "
                "No new version was pushed; investigate the active Kaggle session before retrying."
            )
        print(f"Kaggle Worker #2 is {status}; waiting 15 seconds for the session to finish before pushing.", flush=True)
        time.sleep(15)




SECRETS_DATASET_ID = "jihangaming/nova-worker-2-secrets"
SECRETS_DATASET_MOUNT = pathlib.Path("/kaggle/input/nova-worker-2-secrets")
SECRETS_FALLBACK_MARKER = "NOVA_WORKER2_PRIVATE_SECRETS_FALLBACK"


def patch_worker_secrets_cell(notebook):
    """Add a private-dataset fallback to the first credential initialization cell."""
    code_cells = [
        cell for cell in notebook.get("cells", [])
        if cell.get("cell_type") == "code"
    ]
    if not code_cells:
        raise RuntimeError("No code cell found for Worker #2 credential initialization.")
    cell = code_cells[0]
    source = cell.get("source", [])
    source = "".join(source) if isinstance(source, list) else str(source)
    if SECRETS_FALLBACK_MARKER in source:
        return False
    if "UserSecretsClient" not in source or "HUMBLE_QUEUE_URL" not in source:
        raise RuntimeError("Unexpected first code cell; refusing to rewrite credential initialization.")

    replacement = r'''# NOVA_WORKER2_PRIVATE_SECRETS_FALLBACK
import os, sys, json, time, shutil, subprocess
from pathlib import Path

SECRET_FILES = {
    "HUMBLE_QUEUE_URL": "humble_queue_url.txt",
    "HUMBLE_WORKER_TOKEN": "humble_worker_token.txt",
    "NOVA_GOOGLE_CLIENT_ID": "nova_google_client_id.txt",
    "NOVA_GOOGLE_CLIENT_SECRET": "nova_google_client_secret.txt",
    "NOVA_GOOGLE_REFRESH_TOKEN": "nova_google_refresh_token.txt",
}
SECRETS = {}
secret_client = None
try:
    from kaggle_secrets import UserSecretsClient
    secret_client = UserSecretsClient()
except Exception as exc:
    print("Kaggle Secrets API unavailable; trying the attached private credentials dataset.")

for name, filename in SECRET_FILES.items():
    value = None
    if secret_client is not None:
        try:
            value = secret_client.get_secret(name)
        except Exception:
            value = None
    if not value:
        secret_path = Path("/kaggle/input/nova-worker-2-secrets") / filename
        if secret_path.is_file():
            value = secret_path.read_text(encoding="utf-8").strip()
    if value:
        SECRETS[name] = str(value).strip()
        print(name + ": CONNECTED")
    else:
        print(name + ": MISSING")

missing = [name for name in SECRET_FILES if not SECRETS.get(name)]
if missing:
    raise RuntimeError(
        "Worker #2 credentials unavailable. Confirm private dataset "
        "jihangaming/nova-worker-2-secrets is attached and accessible. "
        "Missing labels: " + ", ".join(missing)
    )

QUEUE_URL = SECRETS["HUMBLE_QUEUE_URL"].rstrip("/")
WORKER_TOKEN = SECRETS["HUMBLE_WORKER_TOKEN"]
print("\nSESSION 1 COMPLETE — credentials available; values hidden.")
'''
    cell["source"] = replacement.splitlines(keepends=True)
    cell["execution_count"] = None
    cell["outputs"] = []
    return True


def attach_private_secrets_dataset(metadata):
    """Attach the user's dedicated private runtime-credentials dataset."""
    sources = metadata.setdefault("dataset_sources", [])
    if SECRETS_DATASET_ID not in sources:
        sources.append(SECRETS_DATASET_ID)
        return True
    return False


def test_private_secrets_fallback():
    fixture = {
        "cells": [{
            "cell_type": "code",
            "source": [
                "from kaggle_secrets import UserSecretsClient\n",
                "SECRET_NAMES = ['HUMBLE_QUEUE_URL']\n",
            ],
            "execution_count": 1,
            "outputs": [{"output_type": "stream", "text": "old"}],
        }]
    }
    changed = patch_worker_secrets_cell(fixture)
    source = "".join(fixture["cells"][0]["source"])
    assert changed and SECRETS_FALLBACK_MARKER in source
    assert "humble_queue_url.txt" in source
    assert fixture["cells"][0]["execution_count"] is None
    assert fixture["cells"][0]["outputs"] == []
    metadata = {"dataset_sources": ["jihangaming/nova-ace-step-models"]}
    assert attach_private_secrets_dataset(metadata)
    assert not attach_private_secrets_dataset(metadata)
    assert metadata["dataset_sources"].count(SECRETS_DATASET_ID) == 1
    compile(source, "worker2_secrets_cell", "exec")
    print("PRIVATE SECRETS FALLBACK TEST PASSED — credential values are not embedded in source.")


def transform_session_11(source):
    """Turn the existing one-job opt-in cell into a queue-draining loop."""
    old_gate = (
        "# SESSION 11 — Process ONE approved Nova website job.\n"
        "# Leave False during Run All. Set True only when one approved job is ready.\n"
        "RUN_ONE_LIVE_QUEUE_JOB = False\n\n"
        "if not RUN_ONE_LIVE_QUEUE_JOB:\n"
        "    print(\"SESSION 11 SKIPPED — set RUN_ONE_LIVE_QUEUE_JOB = True to process one approved website song.\")\n"
        "else:\n"
    )
    # Kaggle's API may serialize notebook cell text with different line endings or
    # harmless spacing. Normalize first, then locate the manual opt-in gate by its
    # executable structure rather than requiring a byte-for-byte comment match.
    source = source.replace("\r\n", "\n").replace("\r", "\n")
    gate_pattern = re.compile(
        r'(?m)^RUN_ONE_LIVE_QUEUE_JOB\s*=\s*False[ \t]*\n'
        r'[ \t]*\n'
        r'if not RUN_ONE_LIVE_QUEUE_JOB:[ \t]*\n'
        r'[ \t]+print\([^\n]*\)[ \t]*\n'
        r'else:[ \t]*\n'
    )
    gate_match = gate_pattern.search(source)
    if not gate_match:
        raise RuntimeError(
            "Could not safely identify the Session 11 manual safety switch. "
            "The Kaggle notebook was not modified or pushed."
        )

    body = source[gate_match.end():]
    import io
    import tokenize
    lines = body.splitlines()
    protected_string_lines = set()
    for token in tokenize.generate_tokens(io.StringIO("if True:\n" + body).readline):
        if token.type == tokenize.STRING and token.end[0] > token.start[0]:
            # Token positions include the synthetic "if True:" line above; convert them back to body-relative lines.
            protected_string_lines.update(range(token.start[0] - 1, token.end[0]))
    dedented = []
    for line_number, line in enumerate(lines, start=1):
        if line_number not in protected_string_lines and line:
            if not line.startswith("    "):
                raise RuntimeError("Session 11 indentation differs from the verified manual notebook; refusing automatic rewrite.")
            line = line[4:]
        dedented.append(line)
    body = "\n".join(dedented)

    old_empty = (
        '    if not job:\n'
        '        print("No approved song is waiting. No job was claimed.")\n'
        '    else:\n'
    )
    new_empty = (
        '    if not job:\n'
        '        if auto_idle_since is None:\n'
        '            auto_idle_since = time.monotonic()\n'
        '            print("Queue is empty. Waiting briefly for newly approved songs...")\n'
        '        idle_for = time.monotonic() - auto_idle_since\n'
        '        if idle_for >= AUTO_IDLE_EXIT_SECONDS:\n'
        '            print(f"No approved jobs for {int(idle_for)} seconds. Kaggle Worker #2 is exiting to avoid idle GPU usage.")\n'
        '            break\n'
        # Refresh the server heartbeat while the automatic queue loop is idle.\n        '        worker2_status("online", "Kaggle Worker #2 is ready and waiting.")\n'
        '        time.sleep(AUTO_POLL_SECONDS)\n'
        '        continue\n'
        '    else:\n'
        '        auto_idle_since = None\n'
    )
    if old_empty not in body:
        raise RuntimeError("Could not find the expected empty-queue branch in Session 11; refusing automatic rewrite.")
    body = body.replace(old_empty, new_empty, 1)

    # The replacement adds lines, so rebuild multiline-string protection from the final body.
    protected_string_lines = set()
    for token in tokenize.generate_tokens(io.StringIO(body).readline):
        if token.type == tokenize.STRING and token.end[0] > token.start[0]:
            protected_string_lines.update(range(token.start[0], token.end[0] + 1))

    header = (
        "# SESSION 11 — Automatic Kaggle Worker #2 queue processor.\n"
        "# This version is launched on demand by GitHub Actions and exits after an idle window.\n"
        f"AUTO_IDLE_EXIT_SECONDS = {IDLE_EXIT_SECONDS}\n"
        f"AUTO_POLL_SECONDS = {POLL_SECONDS}\n"
        "import time\n"
        "auto_idle_since = None\n"
        "print(f'Automatic queue mode: poll every {AUTO_POLL_SECONDS}s; exit after {AUTO_IDLE_EXIT_SECONDS}s with no queued jobs.')\n"
        "while True:\n"
    )
    indented_body = "\n".join(
        ("    " + line) if line and line_number not in protected_string_lines else line
        for line_number, line in enumerate(body.splitlines(), start=1)
    )
    return header + indented_body + "\n"


def main():
    if "--test-local" in sys.argv:
        test_private_secrets_fallback()
        # The checked-in setup notebook intentionally contains no live queue
        # processor. Session 11 is maintained in the Kaggle kernel itself, so
        # test the transformation logic with a small representative safety-gate
        # fixture rather than requiring Session 11 to exist in the setup notebook.
        fixture_source = (
            "# SESSION 11 — test fixture.\n"
            "# Manual opt-in safety gate.\n"
            "RUN_ONE_LIVE_QUEUE_JOB = False\n\n"
            "if not RUN_ONE_LIVE_QUEUE_JOB:\n"
            "    print(\"SESSION 11 SKIPPED — manual test fixture.\")\n"
            "else:\n"
            "    while True:\n"
            "        job = None\n"
            "        if not job:\n"
            "            print(\"No approved song is waiting. No job was claimed.\")\n"
            "        else:\n"
            "            print(\"Process one approved job.\")\n"
        )
        transformed = transform_session_11(fixture_source)
        compile(transformed, "session_11_fixture", "exec")
        repo_root = pathlib.Path(__file__).resolve().parents[1]
        source_path = repo_root / "kaggle" / "Nova_Worker_2_Kaggle.ipynb"
        source_nb = json.loads(source_path.read_text(encoding="utf-8"))
        real_matches = []
        for cell_index, candidate in enumerate(source_nb.get("cells", [])):
            if candidate.get("cell_type") != "code":
                continue
            candidate_source = candidate.get("source", [])
            candidate_source = "".join(candidate_source) if isinstance(candidate_source, list) else str(candidate_source)
            if "RUN_ONE_LIVE_QUEUE_JOB" in candidate_source and "SESSION 11" in candidate_source:
                real_matches.append((cell_index, candidate_source))
        if len(real_matches) != 1:
            raise RuntimeError(f"Expected one checked-in Session 11 cell; found {len(real_matches)}.")
        real_index, real_source = real_matches[0]
        if re.search(r"(?m)^RUN_ONE_LIVE_QUEUE_JOB\s*=\s*True\s*$", real_source):
            compile(real_source, f"real_session_11_one_shot_{real_index}", "exec")
            print("CHECKED-IN NOTEBOOK SESSION 11 ONE-SHOT TEST PASSED.", flush=True)
        else:
            real_transformed = transform_session_11(real_source)
            compile(real_transformed, f"real_session_11_cell_{real_index}", "exec")
            print("CHECKED-IN NOTEBOOK SESSION 11 TRANSFORM TEST PASSED.", flush=True)
        print("LOCAL TRANSFORM TEST PASSED — fixture transformation and checked-in Session 11 compile.", flush=True)
        return

    if not os.environ.get("KAGGLE_API_TOKEN"):
        raise RuntimeError("KAGGLE_API_TOKEN secret is missing.")
    with tempfile.TemporaryDirectory(prefix="nova-kaggle-worker2-") as tmp:
        folder = pathlib.Path(tmp)
        # Rebuild from the checked-in notebook instead of pulling the deleted kernel.
        repo_root = pathlib.Path(__file__).resolve().parents[1]
        source_notebook = repo_root / "kaggle" / "Nova_Worker_2_Kaggle.ipynb"
        if not source_notebook.is_file():
            raise RuntimeError(f"Checked-in Worker #2 notebook is missing: {source_notebook}")
        notebook_path = folder / "Nova_Worker_2_Kaggle.ipynb"
        notebook_path.write_text(source_notebook.read_text(encoding="utf-8"), encoding="utf-8")
        metadata_path = folder / "kernel-metadata.json"
        metadata = {
            "id": KERNEL_ID,
            "title": "Nova Music Studio Worker 2",
            "code_file": notebook_path.name,
            "language": "python",
            "kernel_type": "notebook",
            "is_private": "true",
            "enable_gpu": "true",
            "enable_internet": "true",
            "dataset_sources": [
                "jihangaming/nova-ace-step-models",
                SECRETS_DATASET_ID,
            ],
            "competition_sources": [],
            "kernel_sources": [],
        }
        notebook = json.loads(notebook_path.read_text(encoding="utf-8"))
        if "--diagnose-remote" in sys.argv:
            print("FRESH NOTEBOOK SOURCE READY:", json.dumps({
                "kernel_id": KERNEL_ID,
                "code_file": notebook_path.name,
                "cell_count": len(notebook.get("cells", [])),
                "action": "diagnose_only_no_kaggle_push",
            }), flush=True)
            return

        # The API-triggered Kaggle run may not receive editor-attached User Secrets.
        # Attach the private credentials dataset and add a secure file fallback.
        patch_worker_secrets_cell(notebook)
        attach_private_secrets_dataset(metadata)

        manual_matches = []
        manual_true_matches = []
        automatic_matches = []
        for index, cell in enumerate(notebook.get("cells", [])):
            if cell.get("cell_type") != "code":
                continue
            source = cell.get("source", [])
            source = "".join(source) if isinstance(source, list) else str(source)
            source = source.replace("\\r\\n", "\\n").replace("\\r", "\\n")
            if re.search(r"(?m)^RUN_ONE_LIVE_QUEUE_JOB\s*=\s*False\s*$", source):
                manual_matches.append((index, cell, source))
            if re.search(r"(?m)^RUN_ONE_LIVE_QUEUE_JOB\s*=\s*True\s*$", source):
                manual_true_matches.append((index, cell, source))
            if "# SESSION 11 — Automatic Kaggle Worker #2 queue processor." in source:
                automatic_matches.append((index, cell, source))

        if len(manual_matches) == 1 and len(automatic_matches) == 0:
            index, cell, source = manual_matches[0]
            transformed = transform_session_11(source)
            compile(transformed, f"session_11_cell_{index}", "exec")
            cell["source"] = transformed.splitlines(keepends=True)
            cell["execution_count"] = None
            cell["outputs"] = []
        elif len(manual_matches) == 0 and len(manual_true_matches) == 1 and len(automatic_matches) == 0:
            index, cell, one_shot_source = manual_true_matches[0]
            compile(one_shot_source, f"session_11_one_shot_{index}", "exec")
            print("Session 11 one-shot mode detected and validated; preserving the proven single-job code without queue-loop transformation.", flush=True)
        elif len(manual_matches) == 0 and len(manual_true_matches) == 0 and len(automatic_matches) == 1:
            index, cell, transformed = automatic_matches[0]
            compile(transformed, f"session_11_existing_automatic_{index}", "exec")
            print("Existing automatic Session 11 detected and validated; reusing it without re-transforming.", flush=True)
        else:
            code_cells = []
            for cell_index, candidate in enumerate(notebook.get("cells", [])):
                if candidate.get("cell_type") != "code":
                    continue
                candidate_source = candidate.get("source", [])
                candidate_source = "".join(candidate_source) if isinstance(candidate_source, list) else str(candidate_source)
                normalized = candidate_source.replace("\\r\\n", "\\n").replace("\\r", "\\n")
                code_cells.append({
                    "index": cell_index,
                    "has_manual_switch_name": "RUN_ONE_LIVE_QUEUE_JOB" in normalized,
                    "has_manual_switch_false": bool(re.search(r"(?m)^RUN_ONE_LIVE_QUEUE_JOB\s*=\s*False\s*$", normalized)),
                    "has_automatic_session_11": "# SESSION 11 — Automatic Kaggle Worker #2 queue processor." in normalized,
                    "has_session_11_heading": "SESSION 11" in normalized,
                    "first_line": normalized.splitlines()[0][:160] if normalized.splitlines() else "",
                })
            print("KAGGLE NOTEBOOK DIAGNOSTICS:", json.dumps({
                "kernel_id": metadata.get("id"),
                "code_file": metadata.get("code_file"),
                "cell_count": len(notebook.get("cells", [])),
                "code_cell_count": len(code_cells),
                "manual_session_matches": len(manual_matches),
                "automatic_session_matches": len(automatic_matches),
                "candidate_cells": code_cells,
                "action": "diagnose_only_no_notebook_write_no_kaggle_push",
            }, ensure_ascii=False), flush=True)
            raise RuntimeError(
                "Expected exactly one original manual Session 11 cell or one validated automatic Session 11 cell; "
                f"found manual={len(manual_matches)}, automatic={len(automatic_matches)}. No Kaggle push was attempted."
            )
        notebook_path.write_text(json.dumps(notebook, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        metadata["enable_gpu"] = "true"
        metadata["enable_internet"] = "true"
        metadata["machine_shape"] = "NvidiaTeslaT4"
        metadata_path.write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

        # Re-parse and compile the transformed cell before uploading anything to Kaggle.
        check = json.loads(notebook_path.read_text(encoding="utf-8"))
        checked_source = "".join(check["cells"][index]["source"])
        compile(checked_source, "session_11_automatic", "exec")
        metadata_path.write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print("Notebook preflight passed: Session 11 code validated; private model and credentials datasets attached; credential values excluded; GPU T4 x2 requested.", flush=True)
        # Never create a second Kaggle version while an earlier run is active.
        refuse_duplicate_kaggle_launch()
        run(["kaggle", "kernels", "push", "-p", str(folder), "--accelerator", "NvidiaTeslaT4", "--timeout", str(RUN_TIMEOUT_SECONDS)])
        print("Kaggle Worker #2 launch request submitted.", flush=True)


if __name__ == "__main__":
    main()
