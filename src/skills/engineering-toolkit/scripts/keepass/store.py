"""Read key-only KeePass credentials locally; CLI output contains metadata only."""
from __future__ import annotations

import argparse
import base64
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import urllib.parse
import xml.etree.ElementTree as ET


class CredentialError(RuntimeError):
    """Safe diagnostic; never include decrypted data in an exception."""


def _uuid_hex(value: str) -> str:
    compact = value.replace('-', '')
    if re.fullmatch(r'[0-9a-fA-F]{32}', compact):
        return compact.lower()
    try:
        raw = base64.b64decode(value, validate=True)
        if len(raw) == 16:
            return raw.hex()
    except (ValueError, TypeError):
        pass
    raise CredentialError('Invalid UUID reference in local credential settings.')


def safe_url(value: str) -> str:
    try:
        parsed = urllib.parse.urlsplit(value)
        if parsed.scheme not in {'http', 'https', 'ssh', 'mssql', 'rdp', 'sftp', 'winrm'} or not parsed.hostname:
            raise ValueError
        if parsed.username or parsed.password or parsed.query or parsed.fragment:
            raise ValueError
        parsed.port  # validate the port
        return value.rstrip('/')
    except ValueError:
        raise CredentialError('Credential entry requires a valid URL without embedded credentials/query/fragment.') from None


class Credentials:
    def __init__(self, values: dict[str, str], secrets: list[str], identities: list[dict]):
        self._values = values
        self._secrets = tuple(sorted(set(v for v in secrets if v), key=len, reverse=True))
        self.identities = identities

    def __repr__(self):
        return f'<Credentials variables={len(self._values)} values=withheld>'

    def get(self, name: str) -> str:
        if name not in self._values:
            raise CredentialError('Required process variable is not mapped in this credential profile.')
        return self._values[name]

    def environment(self, inherited: dict[str, str] | None = None) -> dict[str, str]:
        result = dict(inherited) if inherited is not None else {}
        result.update(self._values)
        return result

    def redact(self, text: str) -> str:
        variants = set()
        for secret in self._secrets:
            variants.update((secret, urllib.parse.quote(secret, safe=''), urllib.parse.quote_plus(secret),
                             json.dumps(secret, ensure_ascii=False)[1:-1], json.dumps(secret)[1:-1],
                             base64.b64encode(secret.encode('utf-8')).decode('ascii')))
        for value in sorted(variants, key=len, reverse=True):
            if value:
                text = text.replace(value, '[REDACTED]')
        text = re.sub(r'(?im)^((?:set-cookie|authorization|proxy-authorization)\s*:).*$', r'\1 [REDACTED]', text)
        text = re.sub(r'(?i)(["\']?(?:password|passwd|api[_-]?key|access[_-]?key|secret[_-]?key|token)["\']?\s*[:=]\s*)("(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|[^\s,}\]]+)',
                      r'\1"[REDACTED]"', text)
        return text

    def conflicts_with_argv(self, argv: list[str]) -> bool:
        return any(secret in arg for secret in self._secrets for arg in argv)

    def contains_secret(self, data: bytes) -> bool:
        return any(secret.encode('utf-8') in data for secret in self._secrets)


class CredentialStore:
    def __init__(self, settings_path: str | Path | None = None):
        self.settings_path = Path(settings_path or os.environ.get('KEEPASS_SETTINGS_PATH') or
                                  Path(__file__).resolve().parents[5] / '.local' / 'keepass' / 'settings.local.json')
        try:
            self.settings = json.loads(self.settings_path.read_text(encoding='utf-8-sig'))
        except (OSError, ValueError):
            raise CredentialError('KeePass local settings are unavailable or invalid; secret values withheld.') from None
        if not isinstance(self.settings, dict) or set(self.settings) != {'database', 'key_file', 'cli', 'profiles'}:
            raise CredentialError('KeePass settings must contain database, key_file, cli and profiles only.')
        self._entries = None

    def _read(self):
        if self._entries is not None:
            return self._entries
        for name in ('database', 'key_file', 'cli'):
            if not isinstance(self.settings.get(name), str) or not Path(self.settings[name]).is_file():
                raise CredentialError(f'KeePass {name} file is missing.')
        command = [self.settings['cli'], 'export', '--quiet', '--format', 'xml', '--no-password',
                   '--key-file', self.settings['key_file'], self.settings['database']]
        try:
            completed = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                       stderr=subprocess.PIPE, timeout=45, check=False,
                                       creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        except (OSError, subprocess.TimeoutExpired):
            raise CredentialError('KeePass read failed or timed out; child output withheld.') from None
        if completed.returncode:
            raise CredentialError('KeePass key-only unlock failed; child output withheld.')
        raw = completed.stdout
        if len(raw) > 32 * 1024 * 1024 or b'<!DOCTYPE' in raw.upper() or b'<!ENTITY' in raw.upper():
            raise CredentialError('Unexpected KeePass XML stream; content withheld.')
        try:
            root = ET.fromstring(raw)
        except ET.ParseError:
            raise CredentialError('KeePass returned invalid XML; content withheld.') from None
        if root.tag != 'KeePassFile':
            raise CredentialError('Unexpected KeePass XML root; content withheld.')
        recycle = root.findtext('Meta/RecycleBinUUID')
        entries = {}

        def visit(group):
            if group.findtext('UUID') == recycle:
                return
            for entry in group.findall('Entry'):
                identity = _uuid_hex(entry.findtext('UUID', ''))
                if identity in entries:
                    raise CredentialError('Duplicate UUID in database; credential selection stopped.')
                fields = {item.findtext('Key', ''): item.findtext('Value', '') for item in entry.findall('String')}
                entries[identity] = fields
            for child in group.findall('Group'):
                visit(child)

        for group in root.findall('Root/Group'):
            visit(group)
        self._entries = entries
        return entries

    def _field(self, identity: str, name: str, chain=()) -> str:
        marker = (identity, name)
        if marker in chain or len(chain) >= 10:
            raise CredentialError('Circular or excessive credential field reference.')
        fields = self._read().get(identity)
        if fields is None:
            raise CredentialError('Mapped entry UUID is absent from the current database.')
        value = fields.get(name, '')
        lookup = {'T': 'Title', 'U': 'UserName', 'P': 'Password', 'A': 'URL', 'N': 'Notes'}

        def replace(match):
            want, search_by, search = match.groups()
            if want.upper() not in lookup or search_by.upper() not in {'I', *lookup}:
                raise CredentialError('Unsupported credential field reference.')
            if search_by.upper() == 'I':
                target = _uuid_hex(search)
            else:
                # Deliberately require an exact unique match rather than a partial title search.
                candidates = [key for key, row in self._read().items() if row.get(lookup[search_by.upper()]) == search]
                if len(candidates) != 1:
                    raise CredentialError('Credential field reference is missing or ambiguous.')
                target = candidates[0]
            return self._field(target, lookup[want.upper()], (*chain, marker))

        value = re.sub(r'\{REF:([TUPAN])@([ITUPAN]):([^}]+)\}', replace, value, flags=re.I)
        if re.search(r'\{(?:REF|S|PASSWORD|USERNAME|URL|TOTP)[}:]', value, flags=re.I):
            raise CredentialError('Unresolved credential placeholder; selection stopped.')
        return value

    def load_profile(self, name: str) -> Credentials:
        profiles = self.settings.get('profiles')
        if not isinstance(profiles, dict) or name not in profiles:
            raise CredentialError('Unknown credential profile; no legacy fallback.')
        profile = profiles[name]
        if not isinstance(profile, dict) or set(profile) != {'variables'} or not isinstance(profile['variables'], dict):
            raise CredentialError('Invalid credential profile schema.')
        values, secrets, identities = {}, [], []
        for variable, ref in profile['variables'].items():
            if not re.fullmatch(r'[A-Z][A-Z0-9_]*', variable) or not isinstance(ref, dict):
                raise CredentialError('Invalid process variable mapping.')
            if set(ref) - {'uuid', 'field', 'expected_title', 'expected_username', 'transform', 'sensitive'}:
                raise CredentialError('Credential mappings must contain references, not secret values.')
            if not ref.get('uuid'):
                raise CredentialError(f'Profile {name} needs a mapped entry UUID; no guessed account.')
            identity = _uuid_hex(ref['uuid'])
            row = self._read().get(identity)
            if row is None:
                raise CredentialError(f'Profile {name} entry UUID is missing.')
            for attr, field in (('expected_title', 'Title'), ('expected_username', 'UserName')):
                if attr in ref and self._field(identity, field) != ref[attr]:
                    raise CredentialError(f'Profile {name} entry identity changed; update its mapping deliberately.')
            field = ref.get('field')
            if not isinstance(field, str) or not field:
                raise CredentialError('Credential reference requires a field name.')
            value = self._field(identity, field)
            if not value:
                raise CredentialError(f'Profile {name} required field is empty.')
            transform = ref.get('transform')
            if transform == 'url':
                value = safe_url(value)
            elif transform == 'hostname':
                value = urllib.parse.urlsplit(safe_url(value)).hostname
            elif transform is not None:
                raise CredentialError('Unsupported credential transformation.')
            if ref.get('sensitive', field not in {'Title', 'UserName', 'URL'}) or field == 'Password':
                secrets.append(value)
            values[variable] = value
            if not any(item['uuid'] == identity for item in identities):
                identities.append({'uuid': identity, 'title': row.get('Title', ''), 'username': row.get('UserName', '')})
        if not values:
            raise CredentialError('Empty credential profile.')
        return Credentials(values, secrets, identities)

    def combine(self, names: list[str]) -> Credentials:
        values, secrets, identities = {}, [], []
        for name in names:
            selected = self.load_profile(name)
            for key, value in selected.environment().items():
                if key in values and values[key] != value:
                    raise CredentialError('Conflicting process variable mappings across selected profiles.')
                values[key] = value
            secrets.extend(selected._secrets)
            identities.extend(selected.identities)
        return Credentials(values, secrets, identities)

    def status(self) -> dict:
        self._read()
        rows = []
        for name in self.settings['profiles']:
            try:
                selected = self.load_profile(name)
                rows.append({'profile': name, 'ready': True, 'variables': list(selected.environment()), 'entries': selected.identities})
            except CredentialError as error:
                rows.append({'profile': name, 'ready': False, 'reason': str(error)})
        return {'database_readable': True, 'profiles': rows}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['status'])
    parser.add_argument('--settings')
    args = parser.parse_args()
    result = CredentialStore(args.settings).status()
    total = len(result['profiles'])
    ready = sum(item['ready'] for item in result['profiles'])
    print(json.dumps({'database_readable': True, 'profiles_ready': ready, 'profiles_total': total}))
    return 0 if ready == total else 2


if __name__ == '__main__':
    try:
        sys.exit(main())
    except CredentialError as error:
        print(str(error), file=sys.stderr)
        sys.exit(2)
