#!/usr/bin/env bash
# ============================================================
# Daily backup for Hesi data directory (Linux / tar.gz).
# Packs %HESI_DATA_DIR% into %HESI_BACKUP_DIR%/hesi-data-<yyyyMMdd>.tar.gz,
# then prunes old archives keeping only the newest HESI_BACKUP_KEEP.
#
# Usage (register in cron, daily):
#   export HESI_BACKUP_DIR=/backups/hesi     # required
#   export HESI_DATA_DIR=/srv/hesi/data      # optional; default ./data
#   export HESI_BACKUP_KEEP=14               # optional; default 14
#   scripts/backup-data.sh
# Exit codes: 0 = ok, 1 = config/source failure, 2 = pack failure.
# ============================================================
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DATA_DIR="${HESI_DATA_DIR:-$ROOT/data}"
BACKUP_DIR="${HESI_BACKUP_DIR:-}"
KEEP="${HESI_BACKUP_KEEP:-14}"

if [ -z "$BACKUP_DIR" ]; then
  echo "[backup] ERROR: HESI_BACKUP_DIR is not set. Aborting." >&2
  exit 1
fi
if [ ! -d "$DATA_DIR" ]; then
  echo "[backup] ERROR: data dir not found: $DATA_DIR" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"
STAMP="$(date +%Y%m%d)"
DEST="$BACKUP_DIR/hesi-data-$STAMP.tar.gz"

echo "[backup] Source : $DATA_DIR"
echo "[backup] Dest   : $DEST"
echo "[backup] Keep   : $KEEP archives"

# Pack from the parent dir so the archive root is a single folder name.
if ! tar -czf "$DEST" -C "$(dirname "$DATA_DIR")" "$(basename "$DATA_DIR")"; then
  echo "[backup] FAILED: tar exited non-zero." >&2
  exit 2
fi
echo "[backup] Packed OK"

# Prune old archives, keep the newest $KEEP.
ls -1t "$BACKUP_DIR"/hesi-data-*.tar.gz 2>/dev/null | tail -n +"$((KEEP + 1))" | while read -r f; do
  echo "[backup] Pruned old backup: $f"
  rm -f "$f"
done

echo "[backup] Done."
exit 0
