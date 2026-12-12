
import os
import json
from gradio_client import Client

SPACE_URL = "https://ace-music-ace-step-v1-5.hf.space"

def main():
    token = os.environ.get("HF_TOKEN")

    if not token:
        raise RuntimeError("HF_TOKEN is missing.")

    print("Connecting to ACE-Step...")
    client = Client(SPACE_URL, token=token)

    print("\nConnected successfully.")

    api = client.view_api(
        return_format="dict",
        print_info=False
    )

    endpoints = api.get("named_endpoints", {})

    if "/generation_wrapper" not in endpoints:
        raise RuntimeError(
            "The /generation_wrapper endpoint was not found."
        )

    endpoint = endpoints["/generation_wrapper"]

    print("\n=========================================")
    print("GENERATION WRAPPER DETAILS")
    print("=========================================")

    print(json.dumps(
        endpoint,
        indent=2,
        ensure_ascii=False,
        default=str
    ))

    print("\n=========================================")
    print("INSPECTION COMPLETE")
    print("No music was generated.")
    print("No Google Drive files were uploaded.")
    print("No project metadata was changed.")
    print("=========================================")

if __name__ == "__main__":
    main()
