# Humble AI Music Studio

Cloud music-production workspace. GitHub stores projects and worker code; Google Colab supplies an on-demand GPU runtime; Google Drive stores generated audio.

## Colab GPU worker (first setup)

1. Open [the Colab worker notebook](https://colab.research.google.com/github/foreverhumble19/humble-ai-music-studio/blob/feature/colab-worker-integration/colab/Humble_Music_Studio_Worker.ipynb).
2. In Colab, open **Secrets** and add \`GITHUB_TOKEN\` with repository Contents read/write permission. Enable notebook access to the secret.
3. Choose a GPU runtime if one is available, connect, then choose **Runtime → Run all**.
4. Keep the runtime active while songs are being generated. Stop the cell to stop queue processing.

The launcher mounts Google Drive, downloads the current worker from this repository, installs ACE-Step 1.5, starts its local Gradio server, and polls GitHub for projects whose metadata status is exactly \`Approved for generation\`.

## Important notes

- Google Colab requires a user to connect the runtime; GitHub or the website cannot silently start a free GPU session.
- The current worker uses the 49-input \`/generation_wrapper\` layout previously inspected for the ACE-Step 1.5 interface. Local Gradio API versions may differ; validate the first test generation before using production projects.
- Generated MP3s are copied into \`Humble AI Music Studio/Songs\` or \`Instrumentals\` in the mounted Drive.
- The worker does not create GitHub approval. It only processes a project already marked \`Approved for generation\`.
- Never commit or share your GitHub token. Store it only in Colab Secrets.
- The website's existing browser-only song creation and lyric approval flow is preserved for now; it is not yet a GitHub project/approval synchronization service.
