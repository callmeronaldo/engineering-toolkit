"""Run an existing skill/CLI with KeePass credentials in its child environment."""
import argparse
import os
import subprocess
import sys

from store import CredentialError, CredentialStore


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--profile', action='append', required=True)
    parser.add_argument('--settings')
    parser.add_argument('--timeout', type=int, default=300)
    parser.add_argument('command', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    command = args.command[1:] if args.command[:1] == ['--'] else args.command
    if not command or args.timeout < 1:
        raise CredentialError('Provide a command after -- and a positive timeout.')
    executable = os.path.basename(command[0]).lower()
    if executable in {'cmd', 'cmd.exe'}:
        raise CredentialError('Use a program and argument array, not a shell command string.')
    if executable in {'sh', 'sh.exe', 'bash', 'bash.exe', 'zsh'}:
        from pathlib import Path
        if len(command) < 2 or not Path(command[1]).is_file() or Path(command[1]).suffix != '.sh':
            raise CredentialError('Use a reviewed shell script file, not an inline shell command.')
    if os.path.basename(command[0]).lower() in {'powershell', 'powershell.exe', 'pwsh', 'pwsh.exe'} and any(
            arg.lower() in {'-command', '-c', '-encodedcommand', '-enc'} for arg in command[1:]):
        raise CredentialError('Use PowerShell -File with a reviewed skill script, not inline commands.')
    selected = CredentialStore(args.settings).combine(args.profile)
    if selected.conflicts_with_argv(command):
        raise CredentialError('Selected credential appeared in argv; use the child environment.')
    try:
        result = subprocess.run(command, env=selected.environment(os.environ), stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, timeout=args.timeout, check=False)
    except subprocess.TimeoutExpired as error:
        for data, stream in ((error.stdout, sys.stdout), (error.stderr, sys.stderr)):
            if data:
                stream.write(selected.redact(data.decode('utf-8', errors='replace') if isinstance(data, bytes) else data))
        print('Credential-backed child timed out; no automatic retry.', file=sys.stderr)
        return 124
    except OSError:
        raise CredentialError('Could not start the credential-backed child; details withheld.') from None
    sys.stdout.write(selected.redact(result.stdout.decode('utf-8', errors='replace')))
    sys.stderr.write(selected.redact(result.stderr.decode('utf-8', errors='replace')))
    return result.returncode


if __name__ == '__main__':
    try:
        sys.exit(main())
    except CredentialError as error:
        print(str(error), file=sys.stderr)
        sys.exit(2)
