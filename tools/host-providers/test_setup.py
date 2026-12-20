import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('setup', Path(__file__).with_name('setup.py'))
setup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(setup)

class ProfileTests(unittest.TestCase):
    def test_isolated_config(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'profile'
            setup.write_profile(path, 'qwen4-test', 'local-secret')
            self.assertEqual(path.stat().st_mode & 0o777, 0o700)
            self.assertEqual((path / 'models.json').stat().st_mode & 0o777, 0o600)
            self.assertIn('127.0.0.1:11435', (path / 'models.json').read_text())
            self.assertNotIn('deepseek', (path / 'models.json').read_text().lower())
            setup.write_profile(path, 'qwen4-test', 'local-secret')
            saved = (path / 'models.json').read_bytes()
            with self.assertRaises(SystemExit):
                setup.write_profile(path, 'qwen4-different', 'local-secret')
            self.assertEqual(saved, (path / 'models.json').read_bytes())

    def test_no_proxy_no_redirect(self):
        with patch('urllib.request.build_opener') as build:
            import io
            build.return_value.open.return_value.__enter__.return_value = io.BytesIO(b'{"data":[{"id":"qwen4-test"},{"id":"deepseek"}]}')
            self.assertEqual(setup.discover('secret'), ['qwen4-test'])
            request = build.return_value.open.call_args.args[0]
            self.assertEqual(request.full_url, 'http://127.0.0.1:11435/v1/models')
            self.assertEqual(request.headers['Authorization'], 'Bearer secret')
            self.assertEqual(build.call_args.args[0].proxies, {})
            self.assertIsNone(build.call_args.args[1].redirect_request(None,None,302,None,None,'https://example.com'))

if __name__ == '__main__':
    unittest.main()
