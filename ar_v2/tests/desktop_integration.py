"""Run with python -m ar_v2.tests.desktop_integration. No production server or project is used."""
import io
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import threading

from PIL import Image
import numpy as np
from ar_v2.config import load_config
from ar_v2.server import create_server
from ar_v2.tests.test_scene import _b3dm, _tile, _write_tileset


def main():
    repo = Path(__file__).resolve().parents[2]
    with tempfile.TemporaryDirectory() as temp, tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=repo, suffix=".yaml", prefix="ar-v2-synthetic-", delete_on_close=False) as config:
        base = Path(temp)
        inputs = base / "synthetic"
        inputs.mkdir()
        texture = io.BytesIO()
        Image.new("RGB", (8, 8), color="red").save(texture, "JPEG")
        _b3dm(inputs / "fixture.b3dm", texture=texture.getvalue())
        matrix = np.eye(4)
        matrix[0, 3] = 6378137
        _write_tileset(inputs / "tileset.json", _tile("fixture.b3dm", transform=matrix.ravel(order="F").tolist()))
        (inputs / "trajectory.json").write_text("{}")
        (inputs / "synthetic.mp4").write_bytes(b"fixture for scene preparation and diagnostics only")
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            render_port = sock.getsockname()[1]
        json.dump({"schema_version": "ar-v2-project/v1", "output_dir": str(base / "results"),
                   "inputs": {"project_data": str(inputs), "video": str(inputs / "synthetic.mp4"),
                              "trajectory": str(inputs / "trajectory.json"), "tileset": str(inputs / "tileset.json")},
                   "scene": {"origin_wgs84": [0, 0, 0]}, "runtime": {"api_port": 0, "render_port": render_port,
                    "browser": os.environ.get("AR_V2_BROWSER", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe")}}, config)
        config.close()
        with create_server(load_config(config.name)) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                subprocess.run(["node", "ar_v2/tests/desktop_integration.mjs",
                                str(server.server_port), str(inputs / "tileset.json")], cwd=repo, check=True)
            finally:
                server.shutdown()
                thread.join()


if __name__ == "__main__":
    main()
