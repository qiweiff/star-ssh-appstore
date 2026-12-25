"""Verify upstream archives as inert data. No checkout scripts run inside a release."""
import hashlib
import io
import json
import pathlib
import sys
import urllib.request
import zipfile

limit = 64 * 1024 * 1024
doc = json.loads(pathlib.Path('catalog.json').read_bytes())
for item in doc['apps'][1]['releases']:
    for arch, suffix, machine in [('amd64', '64', 62), ('arm64', 'arm64-v8a', 183)]:
        name = f"Xray-linux-{suffix}.zip"
        url = f"https://github.com/XTLS/Xray-core/releases/download/v{item['version']}/{name}"
        if sys.argv[1:]:
            data = (pathlib.Path(sys.argv[1]) / item['version'] / name).read_bytes()
        else:
            with urllib.request.urlopen(url, timeout=60) as response:
                data = response.read(limit+1)
        if len(data) > limit or hashlib.sha256(data).hexdigest() != item[arch]:
            raise ValueError(f"Unexpected SHA-256 or length for {url}")
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            for member in ['xray', 'geoip.dat', 'geosite.dat']:
                if archive.namelist().count(member) != 1 or not (0 < archive.getinfo(member).file_size <= limit):
                    raise ValueError(f"Missing or oversized {member}")
            with archive.open('xray') as binary:
                header = binary.read(20)
                if header[:6] != b'\x7fELF\x02\x01' or int.from_bytes(header[18:20], 'little') != machine:
                    raise ValueError(f"Unexpected ELF for {url}")
        print(item['version'], arch, 'OK')
