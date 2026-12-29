#!/bin/bash
# Installs the RFC 13 portal on a fresh Ubuntu or Debian server, or updates it.
# Safe to run again: it keeps the existing .env and all data.
set -euo pipefail
REPO=${REPO:-https://github.com/gphantomx/Run-for-Cause-13.git}
DIR=${DIR:-/opt/rfc13}
say() { printf '\n\033[1;33m%s\033[0m\n' "$*"; }
stop() { printf '\n\033[1;31m%s\033[0m\n' "$*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || stop "Run this with sudo: sudo bash install.sh"

ask() { # ask VARIABLE "Question" "default" [secret]
  local answer
  while true; do
    if [ "${4:-}" = secret ]; then read -rsp "$2 (typing stays hidden)${3:+ [Enter = $3]}: " answer; echo
    else read -rp "$2${3:+ [Enter = $3]}: " answer; fi
    answer=${answer:-$3}
    case $answer in
      '') echo "This one is needed." ;;
      *"'"*) echo "It cannot contain a single quote." ;;
      *) printf -v "$1" '%s' "$answer"; return ;;
    esac
  done
}

if ! command -v git >/dev/null || ! command -v curl >/dev/null || ! command -v openssl >/dev/null; then
  say "Installing basic tools"; apt-get update -q; apt-get install -yq git curl openssl ca-certificates
fi
if ! docker compose version >/dev/null 2>&1; then
  say "Installing Docker"; curl -fsSL https://get.docker.com -o /tmp/get-docker.sh; sh /tmp/get-docker.sh
fi

say "Getting the code"
if [ -d "$DIR/.git" ]; then git -C "$DIR" pull --ff-only; else git clone "$REPO" "$DIR"; fi
cd "$DIR"

if [ ! -f .env ]; then
  say "Settings. Press Enter on any key you do not have yet; you can add it later."
  ask DOMAIN "Website address" rfc.streetcause.org
  ask KEY_ID "Razorpay Key ID" not-set
  ask KEY_SECRET "Razorpay Key Secret" not-set secret
  ask SMTP_HOST "Zoho mail server" smtp.zeptomail.in
  ask SMTP_USER "Zoho username" emailapikey
  ask SMTP_PASS "Zoho password or token" not-set secret
  ask FROM "Send emails from this address" rfc@streetcause.org
  umask 077
  cat > .env <<ENV
DOMAIN='$DOMAIN'
BASE_URL='https://$DOMAIN'
POSTGRES_PASSWORD='$(openssl rand -hex 24)'
RAZORPAY_KEY_ID='$KEY_ID'
RAZORPAY_KEY_SECRET='$KEY_SECRET'
RAZORPAY_WEBHOOK_SECRET='$(openssl rand -hex 24)'
SMTP_HOST='$SMTP_HOST'
SMTP_PORT='465'
SMTP_USER='$SMTP_USER'
SMTP_PASS='$SMTP_PASS'
MAIL_FROM='RFC 13 <$FROM>'
MAIL_REPLY_TO=''
MAIL_PER_MINUTE='30'
ENV
  umask 022
  NEW=1
fi

say "Starting the portal. The first time takes a few minutes."
docker compose up -d --build --wait || { docker compose logs --tail 30 app; stop "The portal did not start. The messages above say why."; }

ADDRESS=$(sed -n "s/^BASE_URL='\{0,1\}\([^']*\)'\{0,1\}$/\1/p" .env)
if [ "${NEW:-}" ]; then
  ask ADMIN "Your email for the Admin login" ""
  docker compose exec -T app node scripts/create-admin.js "$ADMIN"
  say "Save that password now. It is not shown again."
  echo "Razorpay webhook address: $ADDRESS/webhooks/razorpay"
  echo "Razorpay webhook secret:  $(sed -n "s/^RAZORPAY_WEBHOOK_SECRET='\(.*\)'$/\1/p" .env)"
fi
say "Running at $ADDRESS"
echo "To add or change keys: nano $DIR/.env, then run this script again."
