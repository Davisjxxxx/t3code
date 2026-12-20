#!/usr/bin/env python3
"""Prepare a separate Pi profile for the existing local Qwen endpoint.
No model inference, T3 service changes, or external network requests.
"""
import argparse
import getpass
import json
import os
from pathlib import Path
import tempfile
import urllib.error
import urllib.request

BASE = 'http://127.0.0.1:11435/v1'
PROFILE = Path.home() / '.config' / 't3-host-providers' / 'pi-local-qwen'

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def discover(token):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    headers = {'Authorization': 'Bearer ' + token} if token else {}
    request = urllib.request.Request(BASE + '/models', headers=headers)
    with opener.open(request, timeout=8) as response:
        data = json.load(response)
    return sorted({m['id'] for m in data['data'] if isinstance(m.get('id'), str) and 'qwen' in m['id'].lower()})


def documents(model, token):
    return {
        'models.json': {'providers': {'local-qwen': {'baseUrl': BASE, 'api': 'openai-completions',
            'apiKey': token or 'local-only', 'models': [{'id': model, 'name': 'Local Qwen', 'contextWindow': 32768, 'maxTokens': 4096,
            'cost': {'input': 0, 'output': 0, 'cacheRead': 0, 'cacheWrite': 0}}]}}},
        'settings.json': {'defaultProvider': 'local-qwen', 'defaultModel': model, 'enabledModels': ['local-qwen/' + model], 'defaultThinkingLevel': 'off'},
    }


def write_profile(profile, model, token):
    if token.startswith(('$', '!')):
        raise SystemExit('Local token begins with a Pi interpolation marker; refusing to store it automatically.')
    docs = documents(model, token)
    profile.mkdir(parents=True, exist_ok=True, mode=0o700)
    if profile.is_symlink() or profile.stat().st_uid != os.getuid():
        raise SystemExit('Unsafe profile directory.')
    profile.chmod(0o700)
    for name, content in docs.items():
        path = profile / name
        if path.is_symlink():
            raise SystemExit('Refusing symlink: ' + str(path))
        if path.exists() and json.loads(path.read_text()) != content:
            raise SystemExit('Existing profile differs; refusing overwrite: ' + str(path))
    for name, content in docs.items():
        path = profile / name
        if path.exists():
            path.chmod(0o600)
            continue
        fd, temp = tempfile.mkstemp(dir=profile)
        try:
            with os.fdopen(fd, 'w') as stream:
                json.dump(content, stream, indent=2)
                stream.write('\n')
            # Atomic, no overwrite; avoids replacing existing files.
            os.link(temp, path)
        finally:
            os.unlink(temp)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--model', help='Exact local model ID, if several Qwen models are advertised')
    parser.add_argument('--discover-only', action='store_true')
    args = parser.parse_args()
    token = os.environ.get('T3_LOCAL_QWEN_TOKEN', '')
    try:
        models = discover(token)
    except urllib.error.HTTPError as error:
        if error.code not in (401, 403) or token:
            raise SystemExit(f'Local model discovery failed (HTTP {error.code}).')
        token = getpass.getpass('Enter the LOCAL llama.cpp token (not a cloud API key): ')
        if not token:
            raise SystemExit('No token provided.')
        models = discover(token)
    except urllib.error.URLError as error:
        raise SystemExit(f'Local endpoint unavailable: {error.reason}. Start existing llama.cpp service first.')
    if not models:
        raise SystemExit('No Qwen model advertised by local endpoint. No changes made.')
    print('Discovered local Qwen model IDs:')
    for model in models:
        print('  ' + repr(model))
    if args.discover_only:
        return
    if args.model is None and len(models) != 1:
        raise SystemExit('Select an exact ID using --model. No profile changed.')
    model = args.model or models[0]
    if model not in models:
        raise SystemExit('Selected model is not advertised by the local endpoint.')
    write_profile(PROFILE, model, token)
    print(f'Pi profile prepared: {PROFILE}')
    print('In T3, add/enable Pi and set PI_CODING_AGENT_DIR to the path above in the instance environment settings.')
    print('Refresh that provider, select local-qwen/' + model + ', and use a supervised thread.')
    print('No T3 service changes or inference calls performed.')

if __name__ == '__main__':
    main()
