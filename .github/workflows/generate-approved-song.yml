
import os
import sys
from gradio_client import Client

SPACE_URL = "https://ace-music-ace-step-v1-5.hf.space"

def main():
    token = os.environ.get("HF_TOKEN")

    if not token:
        raise RuntimeError("HF_TOKEN GitHub Secret is missing.")

    print("Connecting to ACE-Step...")

    client = Client(
        SPACE_URL,
        token=token
    )

    print("Connected successfully.")

    config = client.config

    components = {
        item["id"]: item
        for item in config.get("components", [])
    }

    target = None

    for dependency in config.get("dependencies", []):
        if dependency.get("api_name") == "/generation_wrapper":
            target = dependency
            break

    if target is None:
        raise RuntimeError(
            "Could not find /generation_wrapper in ACE-Step configuration."
        )

    print("\n=========================================")
    print("ACE-STEP LIVE DEFAULT VALUES")
    print("=========================================")

    inputs = target.get("inputs", [])

    print("Total inputs:", len(inputs))

    for index, component_id in enumerate(inputs):
        component = components.get(component_id, {})
        props = component.get("props", {})

        label = props.get("label")
        default = props.get("value")
        component_type = component.get("type")

        choices = props.get("choices")

        print("-----------------------------------------")
        print("INPUT NUMBER:", index)
        print("COMPONENT ID:", component_id)
        print("LABEL:", label)
        print("COMPONENT:", component_type)
        print("DEFAULT VALUE:", repr(default))

        if choices:
            print("CHOICES:", repr(choices))

    print("-----------------------------------------")
    print("=========================================")
    print("INSPECTION COMPLETE")
    print("No music was generated.")
    print("No Google Drive files were uploaded.")
    print("No project metadata was changed.")
    print("=========================================")

if __name__ == "__main__":
    main()
