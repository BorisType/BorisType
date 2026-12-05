#!/bin/sh
# Collect the final run of a disposable HCM container before restart or compose down.
set -eu
umask 077
if [ "$#" -ne 2 ]; then
    echo "Usage: $0 CONTAINER EXISTING_OUTPUT_DIRECTORY" >&2
    exit 2
fi
container=$(docker container inspect --format '{{.Id}}' "$1")
kind=$(docker container inspect --format '{{.State.Status}}' "$container")
case "$kind" in
    running|exited) ;;
    *) echo "Expected a running or exited HCM container, got $kind" >&2; exit 1 ;;
esac
out=$(mktemp -d -- "$2/hcm-incident.XXXXXXXX")
printf 'Evidence directory: %s\n' "$out"

# A container name may be reused by Compose after a recreate. Keep the original ID.
docker wait "$container" >/dev/null
docker container inspect --format \
    'container={{.Id}} image={{.Image}} started={{.State.StartedAt}} finished={{.State.FinishedAt}} exit={{.State.ExitCode}} OOMKilled={{.State.OOMKilled}} ulimits={{json .HostConfig.Ulimits}}' \
    "$container" >"$out/state.txt"
start=$(docker container inspect --format '{{.State.StartedAt}}' "$container")
if ! docker logs --timestamps --since "$start" "$container" >"$out/console.log" 2>&1; then
    echo "Container console unavailable. See console.log for the Docker error." >&2
fi
code=$(docker container inspect --format '{{.State.ExitCode}}' "$container")
case "$code" in
    134|139) ;;
    *) printf 'Container exit %s. Saved state and console log.\n' "$code"; exit 0 ;;
esac
# HCM writes these per-day logs in its Logs volume. Plain control processes have none.
finish=$(docker container inspect --format '{{.State.FinishedAt}}' "$container")
for day in $(printf '%s\n' "${start%%T*}" "${finish%%T*}" | sort -u); do
    for journal in xhttp xhttp_middleware dotnetcore; do
        name="${journal}_${day}.log"
        docker cp "$container:/WebsoftServer/Logs/$name" "$out/$name" 2>>"$out/platform-log-copy.txt" || continue
        chmod 600 "$out/$name"
    done
done
docker cp "$container:/WebsoftServer/core" "$out/core.partial" || {
    echo "Missing core. State and console log retained." >&2
    exit 1
}
# docker cp preserves a file's mtime. A reused container can still hold an older core.
python3 - "$out/core.partial" "$start" <<'PY'
from datetime import datetime
from pathlib import Path
import sys
path = Path(sys.argv[1])
started = datetime.fromisoformat(sys.argv[2].replace("Z", "+00:00"))
with path.open("rb") as data:
    header = data.read(20)
if (header[:4] != b"\x7fELF" or len(header) < 20 or header[5] not in (1, 2)
    or int.from_bytes(header[16:18], "little" if header[5] == 1 else "big") != 4):
    sys.exit("Expected an ELF core file. Inspect the retained partial copy.")
if int(path.stat().st_mtime) < int(started.timestamp()):
    sys.exit("Core predates this run. Inspect the retained partial copy.")
PY
chmod 600 "$out/core.partial"
mv "$out/core.partial" "$out/core"
printf 'Saved ELF core and console log to %s\n' "$out"
