#!/bin/bash
# Backs the database up daily. Logos are in the database, so this is everything.
umask 077
while true; do
  file="/backups/rfc13-$(date -u +%Y%m%d-%H%M%S).dump"
  if pg_dump -h "${PGHOST:-db}" -U "${PGUSER:-rfc13}" -d "${PGDATABASE:-rfc13}" -Fc -f "$file.part" && mv "$file.part" "$file"; then
    echo "backup saved: $file"
    find /backups -name 'rfc13-*.dump' -mtime +30 -delete
    sleep 86400
  else
    echo "BACKUP FAILED, trying again in 10 minutes"
    rm -f "$file.part"
    sleep 600
  fi
done
