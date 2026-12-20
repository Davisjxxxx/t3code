import importlib.util
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("host_policy", Path(__file__).with_name("host-policy.py"))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class HostPolicyTests(unittest.TestCase):
    def test_readonly_bootstrap_and_preserve(self):
        with tempfile.TemporaryDirectory() as root:
            home = Path(root) / "home"
            (home / "userdata").mkdir(parents=True)
            db = home / "userdata/statev2.sqlite"
            with sqlite3.connect(db) as conn:
                conn.executescript("""
                    CREATE TABLE projection_projects(project_id,workspace_root,default_model_selection_json,deleted_at);
                    CREATE TABLE orchestration_v2_projection_threads(payload_json);
                    CREATE TABLE orchestration_v2_projection_runs(status);
                """)
                conn.execute("INSERT INTO projection_projects VALUES(?,?,?,NULL)",
                             ("p","/brand",json.dumps({"instanceId":"claude","model":"claude-haiku-4"})))
                conn.execute("INSERT INTO orchestration_v2_projection_threads VALUES(?)",
                             (json.dumps({"modelSelection":{"instanceId":"codex","model":"astra"}}),))
                conn.execute("INSERT INTO orchestration_v2_projection_runs VALUES('running')")
            before = db.read_bytes()
            projects, threads, active = m.snapshot(home)
            self.assertEqual(active, 1)
            policy = Path(root) / "private/policy.json"
            m.initialize(policy, projects, threads)
            data = m.read_policy(policy)
            self.assertEqual([r["tier"] for r in data["defaultProject"]["routes"]], ["economy","premium"])
            m.add_route(data["defaultProject"], ("claude","claude-haiku-4"), "standard", replace=True)
            m.write_policy(policy, data)
            m.initialize(policy, projects, threads)
            self.assertEqual(m.read_policy(policy)["defaultProject"]["routes"][0]["tier"], "standard")
            self.assertEqual(db.read_bytes(), before)
            self.assertEqual(policy.stat().st_mode & 0o777, 0o600)

    def test_unknown_models_conservative(self):
        self.assertEqual(m.inferred_tier("Gemini Neon High"), "premium")
        self.assertEqual(m.inferred_tier("unknown-model"), "premium")
        self.assertEqual(m.inferred_tier("gemini-3-flash"), "economy")


if __name__ == "__main__":
    unittest.main()
