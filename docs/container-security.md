# Container vulnerability findings

This records the latest local image build and scanner results. A successful build or an empty result
from one scanner is not a security approval.

## Rebuild and scan

From the repository root on Windows, build the local image on `devbuilder` without cache or
registry login/push, then scan that exact tag:

```powershell
ssh devbuilder 'cd /home/marek/projects/monstr && docker build --pull --no-cache -t monstr:local .'
ssh devbuilder '/home/marek/bin/scan-image monstr:local'
```

The scanner wrapper writes the combined report, Grype and Trivy JSON, and scanner logs under `/home/marek/reports`. Keep retrieved artifacts in the ignored `devbuilder-reports/` directory.

For a startup smoke test, run this Bash snippet on `devbuilder`. Docker selects a random host port bound only to loopback; the database is on a temporary filesystem, and the trap removes the container:

```bash
name="monstr-smoke-$$"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
docker run --rm -d --name "$name" \
  -p 127.0.0.1::8000 \
  --tmpfs /tmp:rw,size=64m \
  -e MONSTR_DATABASE_URL=sqlite+aiosqlite:////tmp/monstr-smoke.db \
  monstr:local >/dev/null
port="$(docker port "$name" 8000/tcp | awk -F: '{print $NF}')"
attempt=0
while [ "$attempt" -lt 30 ]; do
  if curl -fsS "http://127.0.0.1:$port/api/health" >/dev/null; then
    curl -fsS "http://127.0.0.1:$port/api/health"
    exit 0
  fi
  attempt=$((attempt + 1))
  sleep 1
done
docker logs "$name"
exit 1
```

## Scan record: 2026-11-28

- Image: `monstr:local`, `sha256:d4416d755b49155af386bd5ab3b0cb9946e80d200eba0524ddaaa57ebb01d298`, `linux/amd64`.
- Runtime: Alpine 3.24.4, Python 3.15.2, SQLite 3.53.4.
- Installed packages: `sqlite-libs` 3.53.4-r0, BusyBox 1.37.0-r31, `libcrypto3` and `libssl3` 3.5.9-r1.
- Grype 0.122.1 (database built 2026-11-28T06:20:09Z) reported 35 package/advisory rows: 14 High, 17 Medium, 3 Low, and 1 Negligible, representing 26 distinct CVEs.
- Trivy 0.76.2 raw JSON contains zero vulnerability rows, while the combined report says `UNKNOWN: 1`. The discrepancy remains unresolved; do not treat the image as clean.
- The fresh build and `/api/health` smoke test passed. The smoke-test container was removed and verified absent. Build log and both scanners' raw outputs/logs are in `devbuilder-reports/`.
- The prior 2026-11-16 Grype report had 16 rows. The new database reports additional advisories; no prior Grype finding tuple disappeared.

## Findings and disposition

`apk upgrade --no-cache` already updates packages from the configured Alpine branch. At scan time,
the official v3.24 package pages listed the same SQLite, BusyBox, and OpenSSL versions installed in
the image. Alpine's release page lists v3.24 as the latest stable branch; the tested
`python:3.15-alpine3.25` tag was unavailable. The Docker build context now excludes `.env*` files,
common private-key/certificate extensions, local databases, virtual environments, caches, and
`node_modules`.

### SQLite

`sqlite-libs` 3.53.4-r0 has 11 findings (4 High, 6 Medium, 1 Low): CVE-2026-119371, CVE-2026-119372,
CVE-2026-119373, CVE-2026-119374, CVE-2026-119375, CVE-2026-119376, CVE-2026-119377,
CVE-2026-119378, CVE-2026-119379, CVE-2026-119586, and CVE-2026-119591. SQLite is required by the
database runtime. The current Alpine v3.24 package index still provides 3.53.4-r0, and Grype lists
no fixed version. Retain it and rescan after an Alpine package update.

### OpenSSL

`libcrypto3` and `libssl3` 3.5.9-r1 each have the same seven findings: CVE-2026-107493,
CVE-2026-107494, CVE-2026-121482, CVE-2026-124709, CVE-2026-35190, CVE-2026-84786, and
CVE-2026-95690. Each package has five High and two Medium rows. OpenSSL is required for Python TLS
and the app's HTTPS clients. Alpine v3.24 currently provides 3.5.9-r1, and Grype lists no fixed
version. Retain it and rescan after an Alpine package update.

### BusyBox

`busybox`, `busybox-binsh`, and `ssl_client` 1.37.0-r31 are three aliases for CVE-2025-60876
(Medium). These are base-image shell/tooling components; Alpine v3.24 currently provides this
version, and Grype lists no fixed version. Do not force-remove foundational BusyBox packages.

### Python

Python 3.15.2 has seven findings: CVE-2026-103995, CVE-2026-115559, CVE-2026-115791,
CVE-2026-116566, CVE-2026-124249, CVE-2026-16052, and CVE-2026-19552 (4 Medium, 2 Low, 1
Negligible). Grype lists fixes only in Python 3.16.0 or 3.16.0a2. Python 3.16 is pre-release, and
the official Python downloads page still lists 3.15.2 as the latest 3.15 release; do not use a
pre-release runtime.

The application now rejects NUL bytes in the API bind host and in source/IP24 declarations,
including nodegroup-derived values. This prevents configured host or port strings from exploiting
the `socket.getaddrinfo()` truncation issue (CVE-2026-116566) through Monstr's network
configuration. It is an application-level mitigation, not a package fix, and Grype will continue
to report Python 3.15.2 until a fixed stable image is available.

The CPython 3.15 backport for NUL rejection was merged in
[python/cpython#160925](https://github.com/python/cpython/pull/160925), but it was not present in
the published 3.15.2 image. Recheck when a stable 3.15.x image includes the backport. Also rebuild
and rescan when Alpine publishes updated v3.24 packages or a newer supported Alpine/Python image
combination becomes available.

## Sources

- [Python releases](https://www.python.org/downloads/)
- [CPython 3.15 NUL-byte backport](https://github.com/python/cpython/pull/160925)
- [Alpine release branches](https://alpinelinux.org/releases/)
- [Alpine v3.24 sqlite-libs](https://pkgs.alpinelinux.org/package/v3.24/main/x86_64/sqlite-libs)
- [Alpine v3.24 BusyBox](https://pkgs.alpinelinux.org/package/v3.24/main/x86_64/busybox)
- [Alpine v3.24 libssl3](https://pkgs.alpinelinux.org/package/v3.24/main/x86_64/libssl3)
