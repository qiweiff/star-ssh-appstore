"""Verify upstream archives as inert data. No checkout scripts run inside a release."""
import hashlib
import io
import json
import pathlib
import re
import sys
import tarfile
import urllib.request
import zipfile

limit = 64 * 1024 * 1024
doc = json.loads(pathlib.Path('catalog.json').read_bytes())


def version_of(item):
    version = item['version']
    if not re.fullmatch(r'(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){2}', version):
        raise ValueError('Invalid version')
    return version


def checked_package(url, relative, digest):
    if sys.argv[1:]:
        with (pathlib.Path(sys.argv[1]) / relative).open("rb") as file:
            data = file.read(limit+1)
    else:
        with urllib.request.urlopen(url, timeout=60) as response:
            data = response.read(limit+1)
    if len(data) > limit or hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"Unexpected SHA-256 or length for {url}")
    return data


def check_elf(header, machine, url):
    if (len(header) < 64 or header[:6] != b'\x7fELF\x02\x01'
            or int.from_bytes(header[16:18], 'little') not in (2, 3)
            or int.from_bytes(header[18:20], 'little') != machine
            or not int.from_bytes(header[24:32], 'little')):
        raise ValueError(f"Unexpected ELF for {url}")


def check_frp(data, prefix, machine, url):
    found = set()
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as archive:
        for member in archive:
            if member.offset_data + member.size > 3 * limit or len(archive.members) > 32:
                raise ValueError('Oversized frp archive')
            if member.isdir() and member.name == prefix:
                continue
            name = member.name.removeprefix(prefix + '/')
            if (name not in {'frpc', 'frps', 'frpc.toml', 'frps.toml', 'LICENSE'}
                    or name in found or member.name != prefix + '/' + name
                    or not member.isreg() or not 0 < member.size <= limit):
                raise ValueError('Unexpected frp archive entry')
            found.add(name)
            if name in ('frps', 'frpc'):
                with archive.extractfile(member) as binary:
                    check_elf(binary.read(64), machine, url)
    if not {'frps', 'frpc'} <= found:
        raise ValueError('Missing frp binary')


apps = {app['id']: app for app in doc['apps']}
if len(apps) != len(doc['apps']):
    raise ValueError("Duplicate application ID")
builtins = {'nginx': 'site-certs', 'xray': 'xray-core', 'frp': 'frp', 'docker': 'docker-engine'}
for app_id, adapter in builtins.items():
    if apps[app_id]['adapter'] != adapter:
        raise ValueError("Unexpected adapter for " + app_id)

for item in apps['frp']['releases']:
    version = version_of(item)
    for arch, machine in [('amd64', 62), ('arm64', 183)]:
        prefix = f"frp_{version}_linux_{arch}"
        name = prefix + '.tar.gz'
        url = f"https://github.com/fatedier/frp/releases/download/v{version}/{name}"
        data = checked_package(url, pathlib.Path('frp') / version / name, item[arch])
        check_frp(data, prefix, machine, url)
        print('frp', version, arch, 'OK')


for app_id, app in apps.items():
    if app_id in builtins:
        continue
    # Compose images are pinned to an OCI index, not a GitHub binary.
    if app['adapter'] == 'docker-compose' and re.fullmatch(r'compose-[a-z0-9][a-z0-9-]{0,39}', app_id):
        continue
    if app['adapter'] != 'linux-binary' or not re.fullmatch(r'tool-[a-z0-9][a-z0-9-]{0,39}', app['id']):
        raise ValueError("Unexpected adapter")
    repo = app['repository']
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{0,63}/[A-Za-z0-9][A-Za-z0-9_-]{0,63}', repo):
        raise ValueError("Invalid repository")
    for item in app['releases']:
        version = version_of(item)
        for arch, machine in [('amd64', 62), ('arm64', 183)]:
            name = f"{repo.split('/')[1]}-linux-{arch}"
            url = f"https://github.com/{repo}/releases/download/v{version}/{name}"
            data = checked_package(url, pathlib.Path(app['id']) / version / name, item[arch])
            check_elf(data[:64], machine, url)
            print(app['id'], version, arch, 'OK')

for item in apps['xray']['releases']:
    version = version_of(item)
    for arch, suffix, machine in [('amd64', '64', 62), ('arm64', 'arm64-v8a', 183)]:
        name = f"Xray-linux-{suffix}.zip"
        url = f"https://github.com/XTLS/Xray-core/releases/download/v{version}/{name}"
        data = checked_package(url, pathlib.Path(version) / name, item[arch])
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            for member in ['xray', 'geoip.dat', 'geosite.dat']:
                if archive.namelist().count(member) != 1 or not (0 < archive.getinfo(member).file_size <= limit):
                    raise ValueError(f"Missing or oversized {member}")
            with archive.open('xray') as binary:
                header = binary.read(64)
                check_elf(header, machine, url)
        print(version, arch, 'OK')
