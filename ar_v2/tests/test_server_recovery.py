"""Exercise the real loopback handler against isolated, synthetic job metadata."""
import http.client
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

from ar_v2.io import load_json, write_json
from ar_v2.job_state import worker_lease
from ar_v2.server import create_server


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.server = create_server({
            "output_dir": directory.name, "project_root": directory.name, "config_path": "fixture.yml",
            "video_path": "test.mp4", "trajectory_path": "test.json", "tileset_path": "test.json",
            "runtime": {"api_port": 0},
        })
        thread = threading.Thread(target=self.server.serve_forever, args=(.02,), daemon=True)
        thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def request(self, method="GET", path="/api/status", port=5289):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        try:
            connection.request(method, path, '{"command":"doctor"}' if method == "POST" else None,
                               {"Origin": f"http://127.0.0.1:{port}", "Content-Type": "application/json"})
            response = connection.getresponse()
            data = response.read()
            return response.status, response.getheader("Access-Control-Allow-Origin"), json.loads(data) if data else None
        finally:
            connection.close()

    def test_desktop_and_independent_viewers_have_exact_origin_support(self):
        for port in (5173, 5198, 5199, 5289):
            origin = f"http://127.0.0.1:{port}"
            self.assertEqual(self.request(port=port)[:2], (200, origin))
            self.assertEqual(self.request("OPTIONS", "/api/jobs", port)[:2], (204, origin))
        self.assertEqual(self.request("OPTIONS", "/api/jobs", 5290)[:2], (403, None))
        self.assertEqual(self.request("POST", "/api/jobs", 5290)[:2], (403, None))

    def test_failed_scene_never_publishes_partial_chunks(self):
        path = self.root / "scene/scene_manifest.json"
        write_json(path, {"status": "failed", "chunks": [{"uri": "partial.glb"}], "issues": [{"message": "bad tile"}]})
        product = self.request()[2]["products"]["scene/scene_manifest.json"]
        self.assertEqual(product["chunks"], [])
        self.assertEqual(product["issues"][0]["message"], "bad tile")

    def test_service_restart_distinguishes_live_and_orphaned_progress(self):
        folder = self.root / "jobs" / "abc"
        write_json(folder / "status.json", {"status": "RUNNING", "job_id": "abc"})
        with worker_lease(folder):
            job = self.request()[2]["jobs"][0]
            self.assertEqual(job["status"], "RUNNING")
            self.assertFalse(job["can_cancel"])
            self.assertEqual(self.request("POST", "/api/jobs")[0], 409)
        self.assertEqual(self.request()[2]["jobs"][0]["status"], "INTERRUPTED")
        self.assertEqual(load_json(folder / "status.json")["status"], "RUNNING")

    def test_completed_output_does_not_enable_next_job_before_process_exit(self):
        started, released = threading.Event(), threading.Event()
        class Finishing:
            def poll(self):
                return 0 if released.is_set() else None
            def wait(self):
                started.set()
                released.wait(5)
                return 0
        try:
            with patch("ar_v2.server.subprocess.Popen", return_value=Finishing()):
                code, _, body = self.request("POST", "/api/jobs")
            self.assertEqual(code, 202)
            self.assertTrue(started.wait(2))
            path = self.root / "jobs" / body["job_id"] / "status.json"
            write_json(path, {"job_id": body["job_id"], "status": "COMPLETED"})
            job = self.request()[2]["jobs"][0]
            self.assertEqual(job["status"], "RUNNING")
            self.assertFalse(job["can_cancel"])
            self.assertEqual(self.request("POST", "/api/jobs")[0], 409)
        finally:
            released.set()
        self.assertEqual(self.request()[2]["jobs"][0]["status"], "COMPLETED")

    def test_launch_failure_and_abrupt_exit_release_busy_state(self):
        with patch("ar_v2.server.subprocess.Popen", side_effect=OSError("synthetic launch error")):
            self.assertEqual(self.request("POST", "/api/jobs")[0], 400)
        self.assertEqual(self.request()[2]["jobs"][0]["status"], "FAILED")
        launch = subprocess.Popen
        with patch("ar_v2.server.subprocess.Popen", side_effect=lambda argv, **kwargs:
                   launch([sys.executable, "-c", "raise SystemExit(9)"], **kwargs)):
            code, _, body = self.request("POST", "/api/jobs")
        self.assertEqual(code, 202)
        path = self.root / "jobs" / body["job_id"] / "status.json"
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline and load_json(path)["status"] != "FAILED":
            time.sleep(.02)
        self.assertEqual(load_json(path)["status"], "FAILED")
        self.assertIn("9", load_json(path)["error"])
