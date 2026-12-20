#!/usr/bin/env python3
"""Host-only policy management. Reads T3 projections without changing its database."""
import argparse
import datetime
import json
import os
import re
import sqlite3
import tempfile
import uuid
from pathlib import Path

os.umask(0o077)
DEFAULT_HOME = Path.home() / ".t3"
DEFAULT_POLICY = Path.home() / ".config/t3-budget/server-0.1.17/policy.json"
TIERS = ("local", "economy", "standard", "premium")


def selection(value):
    if not isinstance(value, dict):
        return None
    provider = value.get("instanceId") or value.get("provider")
    model = value.get("model")
    if isinstance(provider, str) and provider and isinstance(model, str) and model:
        return provider, model
    return None


def inferred_tier(model):
    # Conservative, name-based starting suggestions. No inferred local or free billing.
    name = model.lower()
    if re.search(r"opus|astra|neon|ultra|(?:^|[-_/])pro(?:$|[-_/])|(?:^|[-_/])high(?:$|[-_/])", name):
        return "premium"
    if re.search(r"(^|[-_ /])(haiku|flash|mini|nano)([-_ /]|$)", name):
        return "economy"
    if "sonnet" in name:
        return "standard"
    return "premium"


def snapshot(home):
    db_path = home / "userdata/statev2.sqlite"
    conn = sqlite3.connect(db_path.as_uri() + "?mode=ro", uri=True, timeout=5)
    try:
        projects = conn.execute(
            "SELECT project_id,workspace_root,default_model_selection_json "
            "FROM projection_projects WHERE deleted_at IS NULL"
        ).fetchall()
        threads = [json.loads(row[0]) for row in conn.execute(
            "SELECT payload_json FROM orchestration_v2_projection_threads"
        )]
        active = conn.execute(
            "SELECT count(*) FROM orchestration_v2_projection_runs "
            "WHERE status IN ('queued','preparing','starting','running','waiting')"
        ).fetchone()[0]
        return projects, threads, active
    finally:
        conn.close()


def write_policy(path, data):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "w") as f:
            json.dump(data, f, indent=2)
            f.write("\n")
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def read_policy(path):
    return json.loads(path.read_text())


def add_route(policy, pair, tier, replace=False):
    routes = policy["routes"]
    for row in routes:
        if (row["provider"], row["model"]) == pair:
            if replace:
                row["tier"] = tier
            return
    routes.append(dict(provider=pair[0], model=pair[1], tier=tier))


def initialize(path, projects, threads):
    data = read_policy(path) if path.exists() else {
        "defaultProject": dict(automatic=True, dailyStarts=10, dailyPremium=1,
                               dailyInputBytes=50000, maxInputBytes=12000, routes=[]),
        "projects": {}
    }
    if not isinstance(data.get("defaultProject"), dict):
        raise ValueError("This policy is not the deployable 0.1.17 policy format.")
    identities = set()
    for _, _, raw in projects:
        if raw:
            item = selection(json.loads(raw))
            if item:
                identities.add(item)
    for thread in threads:
        item = selection(thread.get("modelSelection"))
        if item:
            identities.add(item)
    for item in sorted(identities):
        for policy in [data["defaultProject"], *data["projects"].values()]:
            add_route(policy, item, inferred_tier(item[1]))
    if not data["defaultProject"]["routes"]:
        raise ValueError("No saved model selections found. Select a model in T3 first and retry.")
    write_policy(path, data)
    print("Budget policy ready:", path)
    for row in data["defaultProject"]["routes"]:
        print(row["provider"], row["model"], row["tier"], sep=" | ")


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--home", type=Path, default=DEFAULT_HOME)
    p.add_argument("--policy", type=Path, default=DEFAULT_POLICY)
    sub = p.add_subparsers(dest="command", required=True)
    sub.add_parser("init")
    sub.add_parser("check-idle")
    sub.add_parser("list")
    a = sub.add_parser("allow")
    a.add_argument("provider")
    a.add_argument("model")
    a.add_argument("tier", choices=TIERS)
    a = sub.add_parser("approve")
    a.add_argument("thread")
    args = p.parse_args()
    projects, threads, active = snapshot(args.home.resolve())
    if args.command == "check-idle":
        if active:
            raise RuntimeError(f"{active} pending or active runs. Finish them before switching the server.")
        print("No active or queued T3 runs found.")
        return
    if args.command == "init":
        initialize(args.policy, projects, threads)
        return
    if args.command == "list":
        for t in threads:
            pair = selection(t.get("modelSelection"))
            if pair and t.get("deletedAt") is None:
                print(t["id"], *pair, t.get("title", ""), sep=" | ")
        return
    data = read_policy(args.policy)
    default = data["defaultProject"]
    if args.command == "allow":
        for policy in [default, *data["projects"].values()]:
            add_route(policy, (args.provider, args.model), args.tier, replace=True)
    else:
        t = next((t for t in threads if t.get("id") == args.thread and t.get("deletedAt") is None), None)
        if t is None:
            raise ValueError("Unknown thread")
        pair = selection(t.get("modelSelection"))
        if pair is None:
            raise ValueError("Thread has no model selection")
        project = t["projectId"]
        policy = data["projects"].setdefault(project, json.loads(json.dumps(default)))
        add_route(policy, pair, "premium")
        policy["premiumPermit"] = dict(threadId=args.thread, provider=pair[0], model=pair[1],
                                       nonce=str(uuid.uuid4()),
                                       expires=(datetime.datetime.now(datetime.timezone.utc)
                                                + datetime.timedelta(minutes=15)).isoformat())
        print("One premium attempt authorized for 15 minutes. Daily limits still apply.")
    write_policy(args.policy, data)


if __name__ == "__main__":
    try:
        main()
    except (OSError, sqlite3.Error, ValueError, RuntimeError, KeyError) as e:
        raise SystemExit("Budget setup: " + str(e))
