"""Regenerate the static ONNX directory from public metadata. No model downloads."""
import concurrent.futures
import json
import re
import time
from urllib.error import HTTPError
from pathlib import Path
from urllib.request import Request, urlopen

API = "https://huggingface.co/api/models"
ROOT = Path(__file__).resolve().parents[2]


def read(url):
    for attempt in range(3):
        try:
            with urlopen(Request(url, headers={"User-Agent": "ToolDrawer-Model-Index/1"}), timeout=30) as response:
                return json.load(response)
        except HTTPError as error:
            if error.code != 429 or attempt == 2:
                raise
            time.sleep(int(error.headers.get("Retry-After", "90")))


def inspect(model):
    name = model["id"].removeprefix("onnx-community/")
    sha = model["sha"]
    if not re.fullmatch(r"[A-Za-z0-9_.-]+", name) or not re.fullmatch("[a-f0-9]{40}", sha):
        raise ValueError("Invalid repository identifier")
    if not model.get("pipeline_tag") or not any(x["rfilename"].startswith("onnx/") for x in model["siblings"]):
        return None
    files = read(f"{API}/{model['id']}/tree/{sha}/onnx")
    sizes = {x["path"]: x["size"] for x in files if x["type"] == "file"}
    # Report one file, never an estimated full download or memory requirement.
    graphs = {path: size for path, size in sizes.items() if path.endswith(".onnx") and size > 100000}
    if not graphs:
        return None
    file = min(graphs, key=graphs.get)
    tags = model["tags"]
    return dict(name=name, task=model["pipeline_tag"], revision=sha, file=file, bytes=graphs[file],
                license=next((t[8:] for t in tags if t.startswith("license:")), "unknown"),
                transformers="transformers.js" in tags)


if __name__ == "__main__":
    models = read(API + "?author=onnx-community&limit=300&sort=downloads&expand[]=siblings&expand[]=pipeline_tag&expand[]=tags&expand[]=sha")
    with concurrent.futures.ThreadPoolExecutor(2) as pool:
        rows = sorted(filter(None, pool.map(inspect, models)), key=lambda m: m["name"].lower())
    if len(rows) < 200:
        raise ValueError("Incomplete catalog. Review upstream metadata before replacing the snapshot.")
    (ROOT / "public/local-models.json").write_text(json.dumps(rows, indent=2) + "\n")
    print(len(rows), "models")
