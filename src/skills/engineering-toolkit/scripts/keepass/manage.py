"""Interactively add or update a target-bound KeePass credential."""
import argparse
import getpass
import os
import subprocess
import sys
import warnings
from urllib.parse import urlsplit

from store import CredentialError, CredentialStore, safe_url


def target(service, address, username):
    if (not address or not username or any(c.isspace() for c in address) or
            any(c in address for c in '/\\?#@') or '/' in username or
            any(ord(c) < 32 for c in username)):
        raise CredentialError('Invalid target address or username.')
    url = safe_url(f'{service}://{address}')
    parsed = urlsplit(url)
    if parsed.path:
        raise CredentialError('Enter an IP address or hostname, optionally with a port.')
    return f'{service}-{address}-{username}', url


def find(store, title):
    return [(uuid, row) for uuid, row in store._read().items() if row.get('Title') == title]


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('add', 'update'))
    parser.add_argument('--settings', help='Path to local KeePass settings')
    args = parser.parse_args()
    if not sys.stdin.isatty():
        raise CredentialError('Run this command in your own interactive terminal.')

    service = input('Service [ssh/mssql/http/https] (default ssh): ').strip().lower() or 'ssh'
    if service not in {'ssh', 'mssql', 'http', 'https'}:
        raise CredentialError('Unsupported service.')
    address = input('Current IP or hostname (optional port): ').strip()
    username = input('Current username: ').strip()
    title, url = target(service, address, username)
    store = CredentialStore(args.settings)
    matches = find(store, title)

    if args.action == 'add':
        if matches:
            raise CredentialError('Entry already exists; use update instead.')
        identity = None
    else:
        if len(matches) != 1:
            raise CredentialError('Entry is missing or ambiguous; no changes made.')
        identity, _ = matches[0]
        if (store._field(identity, 'UserName') != username or
                safe_url(store._field(identity, 'URL')) != url):
            raise CredentialError('Entry identity does not match the target; no changes made.')
        check = subprocess.run([store.settings['cli'], 'show', '--no-password', '-k',
                                store.settings['key_file'], '-a', 'Title', '-a', 'UserName',
                                '-a', 'URL', store.settings['database'], title],
                               stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                               stderr=subprocess.DEVNULL, check=False)
        if check.returncode or check.stdout.decode('utf-8', errors='replace').splitlines() != [title, username, url]:
            raise CredentialError('Entry selection could not be verified; no changes made.')
        new_address = input('New IP or hostname (Enter to keep): ').strip() or address
        new_username = input('New username (Enter to keep): ').strip() or username
        new_title, new_url = target(service, new_address, new_username)
        if new_title != title and find(store, new_title):
            raise CredentialError('The new target entry already exists; no changes made.')

    cli = store.settings['cli']
    key = store.settings['key_file']
    db = store.settings['database']
    if args.action == 'add':
        command = [cli, 'add', '--no-password', '-k', key, '-u', username,
                   '--url', url, '-p', db, title]
    else:
        command = [cli, 'edit', '--no-password', '-k', key, '-u', new_username,
                   '--url', new_url, '-t', new_title, '-p', db, title]
    with warnings.catch_warnings():
        warnings.simplefilter('error', getpass.GetPassWarning)
        try:
            password = getpass.getpass('Password (hidden): ')
        except getpass.GetPassWarning:
            raise CredentialError('Hidden password input is unavailable; no changes made.') from None
    if not password:
        raise CredentialError('Password must not be empty; no changes made.')
    result = subprocess.run(command, input=(password + '\n').encode('utf-8'),
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
    if result.returncode:
        raise CredentialError('KeePass operation failed; check the entry before retrying.')

    expected_title = title if args.action == 'add' else new_title
    expected_user = username if args.action == 'add' else new_username
    expected_url = url if args.action == 'add' else new_url
    try:
        result = CredentialStore(args.settings)
        saved = find(result, expected_title)
        if (len(saved) != 1 or (identity is not None and saved[0][0] != identity) or
                result._field(saved[0][0], 'UserName') != expected_user or
                safe_url(result._field(saved[0][0], 'URL')) != expected_url or
                result._field(saved[0][0], 'Password') != password):
            raise CredentialError('Saved entry does not match the requested values.')
    except CredentialError as error:
        raise CredentialError(f'Entry may have been saved; verify before retrying. {error}') from None
    del password
    print('Credential saved. Do not send the password; tell the assistant the target and account.')
    if args.action == 'add' or expected_title != title:
        print('The target profile must be bound or rechecked before use.')


if __name__ == '__main__':
    try:
        main()
    except (CredentialError, OSError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
    except (EOFError, KeyboardInterrupt):
        print('\nCancelled; check the entry before retrying.', file=sys.stderr)
        sys.exit(1)
