"""Create a private Google Drive OAuth token for the external Nova GPU worker.

Prerequisites:
  pip install --upgrade google-auth-oauthlib google-auth

Place your Google OAuth Desktop app client-secret JSON beside this script as
client_secret.json, then run:
  python create_google_drive_token.py

The script writes google_oauth_token.json in the current folder. Upload that
file privately to /workspace/secrets/ on your GPU instance. Never commit it,
share it publicly, or paste its contents into chat.
"""
from pathlib import Path
from google_auth_oauthlib.flow import InstalledAppFlow

SCOPES = ["https://www.googleapis.com/auth/drive"]
CLIENT_FILE = Path("client_secret.json")
OUTPUT_FILE = Path("google_oauth_token.json")

if not CLIENT_FILE.exists():
    raise SystemExit("Put your Google OAuth Desktop app client JSON beside this script as client_secret.json.")

flow = InstalledAppFlow.from_client_secrets_file(str(CLIENT_FILE), SCOPES)
credentials = flow.run_local_server(host="localhost", port=0, open_browser=True, access_type="offline", prompt="consent")
OUTPUT_FILE.write_text(credentials.to_json(), encoding="utf-8")
OUTPUT_FILE.chmod(0o600)
print(f"Created {OUTPUT_FILE.resolve()}")
print("Upload this file privately to /workspace/secrets/google_oauth_token.json on your GPU instance.")
print("Do not commit it to GitHub or share its contents.")
