import errno
import json
import os
import pty
import select
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
import warnings
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from store import CredentialError, CredentialStore, safe_url
from manage import main, target


class TargetTest(unittest.TestCase):
    def test_settings_path_after_skill_move(self):
        settings = json.dumps({'database': '/fixture/db', 'key_file': '/fixture/key',
                               'cli': '/fixture/cli', 'profiles': {}})
        with patch.dict(os.environ, {'KEEPASS_SETTINGS_PATH': ''}), \
                patch.object(Path, 'read_text', return_value=settings):
            self.assertEqual(CredentialStore().settings_path,
                             ROOT.parents[4] / '.local/keepass/settings.local.json')
        with patch.dict(os.environ, {'KEEPASS_SETTINGS_PATH': '/fixture/env'}), \
                patch.object(Path, 'read_text', return_value=settings):
            self.assertEqual(CredentialStore().settings_path, Path('/fixture/env'))
            self.assertEqual(CredentialStore('/fixture/explicit').settings_path,
                             Path('/fixture/explicit'))

    def test_addresses(self):
        self.assertEqual(target('ssh', '192.0.2.9', 'tester'),
                         ('ssh-192.0.2.9-tester', 'ssh://192.0.2.9'))
        self.assertEqual(safe_url('mssql://db.example:1433'), 'mssql://db.example:1433')
        self.assertEqual(target('ssh', '[2001:db8::1]:22', 'tester')[1],
                         'ssh://[2001:db8::1]:22')
        for address, username in [('host/path', 'tester'), ('host@other', 'tester'),
                                  ('host:99999', 'tester'), ('host', 'a/b'), ('', 'tester')]:
            with self.subTest(address=address, username=username):
                with self.assertRaises(CredentialError):
                    target('ssh', address, username)


    def test_unavailable_hidden_input_does_not_write(self):
        import getpass

        def unavailable(_prompt):
            warnings.warn('Cannot disable echo', getpass.GetPassWarning)

        with patch('sys.argv', ['manage.py', 'add']), \
                patch('manage.os.umask'), \
                patch('sys.stdin.isatty', return_value=True), \
                patch('builtins.input', side_effect=['ssh', '192.0.2.9', 'tester']), \
                patch('manage.CredentialStore') as store, \
                patch('manage.getpass.getpass', side_effect=unavailable), \
                patch('manage.subprocess.run') as run:
            store.return_value._read.return_value = {}
            store.return_value.settings = {'cli': '/fixture/cli', 'database': '/fixture/db', 'key_file': '/fixture/key'}
            with self.assertRaisesRegex(CredentialError, 'Hidden password input is unavailable'):
                main()
            run.assert_not_called()


@unittest.skipUnless(shutil.which('keepassxc-cli'), 'keepassxc-cli is not installed')
class InteractiveTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='keepass-interactive-test-')
        root = Path(self.tmp.name)
        self.key = root / 'key'
        self.db = root / 'db.kdbx'
        self.settings = root / 'settings.json'
        self.key.write_bytes(os.urandom(32))
        self.key.chmod(0o600)
        self.cli = shutil.which('keepassxc-cli')
        subprocess.run([self.cli, 'db-create', '--set-key-file', str(self.key), str(self.db)],
                       stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                       check=True, timeout=30)
        self.config = {'database': str(self.db), 'key_file': str(self.key),
                       'cli': self.cli, 'profiles': {}}
        self.write_settings()

    def tearDown(self):
        self.tmp.cleanup()

    def write_settings(self):
        self.settings.write_text(json.dumps(self.config), encoding='utf-8')
        self.settings.chmod(0o600)

    def run_interactive(self, action, responses):
        master, slave = pty.openpty()
        command = [sys.executable, '-B', str(ROOT / 'manage.py'), action]
        process = subprocess.Popen(command + ['--settings', str(self.settings)],
                                   stdin=slave, stdout=slave, stderr=slave,
                                   env={**os.environ, 'LANG': 'C', 'LC_ALL': 'C'})
        os.close(slave)
        output = bytearray()
        offset = 0
        try:
            for prompt, reply in responses:
                deadline = time.monotonic() + 20
                while prompt not in output[offset:]:
                    if time.monotonic() >= deadline or process.poll() is not None:
                        self.fail(f'Expected prompt {prompt!r} was not received; tail: {bytes(output[-300:])!r}')
                    if select.select([master], [], [], 0.2)[0]:
                        output.extend(os.read(master, 4096))
                offset = output.index(prompt, offset) + len(prompt)
                os.write(master, reply + b'\n')
            deadline = time.monotonic() + 20
            while time.monotonic() < deadline:
                if select.select([master], [], [], 0.2)[0]:
                    try:
                        output.extend(os.read(master, 4096))
                    except OSError as error:
                        if error.errno != errno.EIO:
                            raise
                        break
                if process.poll() is not None and not select.select([master], [], [], 0)[0]:
                    break
            return process.wait(timeout=5), bytes(output)
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
            os.close(master)

    def entries(self):
        return CredentialStore(self.settings)._read()

    def prompts(self, service=b'', address=b'192.0.2.9', username=b'tester'):
        return [(b'Service [', service), (b'Current IP', address),
                (b'Current username', username)]

    def test_add_update_duplicate_and_profile_identity(self):
        password = b'Synthetic-Password-1!'
        code, output = self.run_interactive('add', self.prompts() + [(b'Password (hidden):', password)])
        self.assertEqual(code, 0)
        self.assertNotIn(password, output)
        entries = self.entries()
        self.assertEqual(len(entries), 1)
        uuid, fields = next(iter(entries.items()))
        self.assertEqual(fields['Password'], password.decode())
        self.assertEqual(fields['URL'], 'ssh://192.0.2.9')

        ref = {'uuid': uuid, 'expected_title': 'ssh-192.0.2.9-tester',
               'expected_username': 'tester'}
        self.config['profiles']['test'] = {'variables': {
            'SSH_HOST': {**ref, 'field': 'URL', 'transform': 'hostname'},
            'SSH_USERNAME': {**ref, 'field': 'UserName'},
            'SSH_PASSWORD': {**ref, 'field': 'Password'},
        }}
        self.write_settings()
        self.assertTrue(CredentialStore(self.settings).status()['profiles'][0]['ready'])

        code, output = self.run_interactive('add', self.prompts())
        self.assertNotEqual(code, 0)
        self.assertIn(b'Entry already exists', output)
        self.assertNotIn(b'Password (hidden):', output)
        self.assertEqual(self.entries()[uuid]['Password'], password.decode())

        password2 = b'Synthetic-Password-2!'
        replies = self.prompts() + [(b'New IP', b''), (b'New username', b''),
                                    (b'Password (hidden):', password2)]
        code, output = self.run_interactive('update', replies)
        self.assertEqual(code, 0)
        self.assertNotIn(password2, output)
        self.assertEqual(self.entries()[uuid]['Password'], password2.decode())
        self.assertTrue(CredentialStore(self.settings).status()['profiles'][0]['ready'])

        password3 = b'Synthetic-Password-3!'
        replies = self.prompts() + [(b'New IP', b'198.51.100.3'), (b'New username', b'other'),
                                    (b'Password (hidden):', password3)]
        code, output = self.run_interactive('update', replies)
        self.assertEqual(code, 0)
        self.assertNotIn(password3, output)
        self.assertEqual(self.entries()[uuid]['Title'], 'ssh-198.51.100.3-other')
        self.assertEqual(self.entries()[uuid]['UserName'], 'other')
        self.assertEqual(self.entries()[uuid]['URL'], 'ssh://198.51.100.3')
        self.assertEqual(self.entries()[uuid]['Password'], password3.decode())
        self.assertFalse(CredentialStore(self.settings).status()['profiles'][0]['ready'])

    def test_mssql_and_missing_update(self):
        code, output = self.run_interactive('update', self.prompts(b'mssql', b'192.0.2.10:1433', b'sa'))
        self.assertNotEqual(code, 0)
        self.assertIn(b'missing or ambiguous', output)
        self.assertFalse(self.entries())
        password = 'Synthetic-密码🔒!'.encode('utf-8')
        code, output = self.run_interactive('add', self.prompts(b'mssql', b'192.0.2.10:1433', b'sa') +
                                            [(b'Password (hidden):', password)])
        self.assertEqual(code, 0)
        self.assertNotIn(password, output)
        fields = next(iter(self.entries().values()))
        self.assertEqual(fields['URL'], 'mssql://192.0.2.10:1433')
        self.assertEqual(fields['Password'], password.decode())

    def test_grouped_entry_is_updated_by_unique_identity(self):
        subprocess.run([self.cli, 'mkdir', '--no-password', '-k', str(self.key),
                        str(self.db), 'group'], stdin=subprocess.DEVNULL,
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True, timeout=30)
        subprocess.run([self.cli, 'add', '--no-password', '-k', str(self.key), '-u', 'tester',
                        '--url', 'ssh://192.0.2.9', '-g', str(self.db),
                        'group/ssh-192.0.2.9-tester'], stdin=subprocess.DEVNULL,
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True, timeout=30)
        uuid = next(iter(self.entries()))
        password = b'Synthetic-Grouped-Password!'
        replies = self.prompts() + [(b'New IP', b''), (b'New username', b''),
                                    (b'Password (hidden):', password)]
        code, output = self.run_interactive('update', replies)
        self.assertEqual(code, 0)
        self.assertNotIn(password, output)
        self.assertEqual(self.entries()[uuid]['Password'], password.decode())

    def test_duplicate_titles_across_groups_are_not_changed(self):
        code, _ = self.run_interactive('add', self.prompts() + [(b'Password (hidden):', b'Synthetic-Only-Password!')])
        self.assertEqual(code, 0)
        subprocess.run([self.cli, 'mkdir', '--no-password', '-k', str(self.key),
                        str(self.db), 'group'], stdin=subprocess.DEVNULL,
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True, timeout=30)
        subprocess.run([self.cli, 'add', '--no-password', '-k', str(self.key), '-u', 'tester',
                        '--url', 'ssh://192.0.2.9', '-g', str(self.db),
                        'group/ssh-192.0.2.9-tester'], stdin=subprocess.DEVNULL,
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True, timeout=30)
        before = self.entries()
        code, output = self.run_interactive('update', self.prompts())
        self.assertNotEqual(code, 0)
        self.assertIn(b'missing or ambiguous', output)
        self.assertEqual(self.entries(), before)

    def test_update_target_collision_is_not_changed(self):
        for address, username in [(b'192.0.2.9', b'tester'), (b'192.0.2.10', b'other')]:
            replies = self.prompts(address=address, username=username) + [(b'Password (hidden):', b'Synthetic-Only-Password!')]
            code, _ = self.run_interactive('add', replies)
            self.assertEqual(code, 0)
        before = self.entries()
        replies = self.prompts() + [(b'New IP', b'192.0.2.10'), (b'New username', b'other')]
        code, output = self.run_interactive('update', replies)
        self.assertNotEqual(code, 0)
        self.assertIn(b'new target entry already exists', output)
        self.assertEqual(self.entries(), before)

    def test_empty_password_does_not_change_database(self):
        code, output = self.run_interactive('add', self.prompts() + [(b'Password (hidden):', b'')])
        self.assertNotEqual(code, 0)
        self.assertIn(b'Password must not be empty', output)
        self.assertFalse(self.entries())
        password = b'Synthetic-Only-Password!'
        code, _ = self.run_interactive('add', self.prompts() + [(b'Password (hidden):', password)])
        self.assertEqual(code, 0)
        before = self.entries()
        replies = self.prompts() + [(b'New IP', b''), (b'New username', b''),
                                    (b'Password (hidden):', b'')]
        code, output = self.run_interactive('update', replies)
        self.assertNotEqual(code, 0)
        self.assertIn(b'Password must not be empty', output)
        self.assertEqual(self.entries(), before)

    def test_noninteractive_is_rejected(self):
        result = subprocess.run([sys.executable, '-B', str(ROOT / 'manage.py'),
                                 'add', '--settings', str(self.settings)],
                                input=b'\n192.0.2.9\ntester\n', stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, timeout=10)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b'interactive terminal', result.stderr)
        self.assertFalse(self.entries())


if __name__ == '__main__':
    unittest.main()
