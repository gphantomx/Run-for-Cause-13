# RFC 13 Volunteer Portal

Selling portal for RFC 13 volunteers at rfc.streetcause.org. Node.js, Postgres, Razorpay and Zoho email, run with Docker on one server.

## Put it on the VPS

You need a Linux VPS with Docker, and a DNS **A record** pointing `rfc.streetcause.org` to its IP address. Ports 80 and 443 must be open.

**Quick way (Ubuntu or Debian).** This installs Docker, asks for your settings, starts the portal and prints the Admin login. Run it again to update.

```
curl -fsSL https://raw.githubusercontent.com/gphantomx/Run-for-Cause-13/main/deploy/install.sh -o install.sh && sudo bash install.sh
```

If the repository is private, GitHub will refuse this download. Copy the project to `/opt/rfc13` yourself and use the manual way.

**Manual way**

1. Copy this project to the server and open its folder.
2. `cp .env.example .env`, then fill in every value in `.env`.
3. `docker compose up -d --build`
4. `docker compose exec app node scripts/create-admin.js you@streetcause.org` prints the Admin password once.
5. Open `https://rfc.streetcause.org/admin/login`. The Overview lists what is still to do: logos, titles, links, page text and the volunteer sheet.

To update later: copy the new code, then run `docker compose up -d --build` again.

### Razorpay

1. Add `rfc.streetcause.org` to the account as an approved website.
2. Add a webhook to `https://rfc.streetcause.org/webhooks/razorpay` with the secret from `.env` and these events:
   `qr_code.credited`, `payment_link.paid`, `payment_link.expired`, `payment_link.cancelled`, `refund.processed`.
3. Try everything with test keys first, then switch to live keys and make one real ₹100 sale.

Other payments on the same Razorpay account are ignored.

### Zoho email

Verify `streetcause.org` with Zoho and add the DNS records it asks for (SPF and DKIM). ZeptoMail suits this better than an ordinary Zoho mailbox, which has a low daily sending limit. Some VPS companies block outgoing email ports: if emails stay in "Waiting" or "Failed" on the Admin Emails page, ask them to open port 465 or 587.

### Backups

The `backup` service saves the database to `./backups` when it starts and then every 24 hours, and keeps 30 days. **Also copy that folder to another place**, because a backup on the same server is lost if the server is lost.

Restore, replacing current data: `docker compose stop app`, then
`docker compose exec -T db pg_restore -U rfc13 -d rfc13 --clean --if-exists < backups/FILE.dump`, then `docker compose start app`.

## How a sale is counted

Only `src/sales.js` changes a sale's status, and only from a signed Razorpay webhook or a reply from Razorpay's API. A payment must be captured, in rupees and for the exact amount. Each payment ID counts once. If a webhook is missed, the portal asks Razorpay directly while the sale page is open and once more before the sale expires. A full refund made in Razorpay removes the units and cancels the pass. Payments that cannot be counted appear under Admin > Transactions.

## Develop

Needs Node 22 and Postgres. `npm install`, then:

- `npm run demo` starts a demo with made-up people and a fake Razorpay. It wipes the database in `DEMO_DATABASE_URL`, whose name must end in `_demo`.
- `npm test` runs the tests. It wipes the database in `TEST_DATABASE_URL`, whose name must end in `_test`.

## Not built yet

Gate scanner, entry counts and the check-in report (15 February release). The database already stores a private QR code per pass, the scanner mark on accounts and a check-in log.
