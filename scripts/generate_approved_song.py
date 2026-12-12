
import os
from gradio_client import Client

SPACE_URL = "https://ace-music-ace-step-v1-5.hf.space"

def main():
    token = os.environ.get("HF_TOKEN")

    if not token:
        raise RuntimeError("HF_TOKEN is missing.")

    print("Connecting to ACE-Step...")

    client = Client(SPACE_URL, token=token)

    print("\nCONNECTED")
    print("Inspecting available API endpoints...")

    api = client.view_api(
        return_format="dict",
        print_info=False
    )

    print("\n================================")
    print("API CONFIGURATION TYPE")
    print("================================")
    print(type(api))

    print("\n================================")
    print("AVAILABLE API NAMES")
    print("================================")

    if isinstance(api, dict):
        print("TOP LEVEL KEYS:", list(api.keys()))

        for key, value in api.items():
            print(f"\nSECTION: {key}")
            print("TYPE:", type(value))

            if isinstance(value, dict):
                for name in value.keys():
                    print("API:", name)

            elif isinstance(value, list):
                for item in value:
                    print(item)

    print("\n================================")
    print("INSPECTION COMPLETE")
    print("No music generated.")
    print("No files uploaded.")
    print("No metadata changed.")
    print("================================")

if __name__ == "__main__":
    main()
