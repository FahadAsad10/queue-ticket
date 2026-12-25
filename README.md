# Queue Ticket

Let people wait for their turn somewhere else.

For a barber, a small clinic, a phone repair shop, the CAF office on a Monday morning. You put a QR code on the
door. People scan it, take a number on their own phone and go get a coffee. The page tells them how many people
are ahead and roughly how long, and it changes when it's their turn. You press **Next** at the counter.

**Live:** https://queue-ticket.m-fahadasadshaikh.workers.dev (runs on Cloudflare Workers' free plan)

**Try the demo:** https://fahadasad10.github.io/queue-ticket/ (the queue lives in your browser; open the customer
page in a second tab to play both sides)

| The counter | A customer's phone | When it's their turn |
|---|---|---|
| ![](docs/counter.png) | ![](docs/phone-waiting.png) | ![](docs/phone-called.png) |

## What it does

- **For the customer:** no app, no sign-up. Scan, optionally type a first name, get a number. The page shows
  people ahead, an estimate, and "now serving". It lights up when you're called (and vibrates on Android).
  You can leave the queue with one tap, which frees your place for everyone behind you.
- **For the counter:** one big Next button, the list of who's waiting and for how long, a "Not here" button
  for people who wandered off, and a switch to stop taking new people near closing time.
- **A printable poster** with the QR code, and a **TV screen** view that shows the number being served.
- **The estimate learns.** It starts at 6 minutes per person and then follows how long you actually take,
  as a moving average. Gaps under 30 seconds or over an hour are clamped, so a lunch break doesn't tell
  the next customer to wait 90 minutes.

![Poster and TV screen](docs/poster.png)

## Run it for free on Cloudflare

There are two versions in this repository: the original for AWS (Python, `src/`, `template.yaml`) and a port for [Cloudflare Workers](https://developers.cloudflare.com/workers/) (TypeScript, `cloudflare/`), whose free plan needs no card. Both serve the same page from `src/*/static/`.

Everything is one Worker:

```
customer phone / counter / TV ──> Worker: page (static files) + JSON API ──> D1 (SQLite): queues, tickets
Cron Trigger, daily ──> same Worker: removes tickets older than a day and queues unused for 30 days
```

- The next number comes from one `UPDATE ... SET last_number = last_number + 1 ... RETURNING`, with the
  open and 300-waiting checks in its `WHERE`. D1 runs writes one at a time, so two phones never get the same number.
- "Next" only applies if `serving` is still the number the counter saw, so a double tap can't skip anyone.
- Phones ask for news every 4 to 5 seconds while the page is open. The free plan's 100,000 requests a day covers
  a small shop's day comfortably.

### Deploy it on Cloudflare

1. Make a free Cloudflare account at [dash.cloudflare.com/sign-up](https://dash.cloudflare.com/sign-up) and open
   **Workers & Pages** once, so it gives you a `workers.dev` address.
2. Create an API token: **My Profile > API Tokens > Create Token**, template **Edit Cloudflare Workers**,
   and add the permission **Account > D1 > Edit**.
3. In this repository on GitHub: **Settings > Secrets and variables > Actions > New repository secret**,
   name `CLOUDFLARE_API_TOKEN`, paste the token.
4. Run **Actions > Deploy to Cloudflare > Run workflow**. The first run creates the database.
   The run's summary shows the app's address.

Or from your own machine: `cd cloudflare && npm ci && npx wrangler login && npx wrangler deploy`.

### Test it

```bash
cd cloudflare && npm ci
npx vitest run        # 12 tests against a SQLite stand-in for D1
node test/smoke.mjs   # starts wrangler dev (the real Workers runtime) and drives it over HTTP
```

## The AWS version

```
phones, counter, TV ──> API Gateway (HTTP API) ──> Lambda (page + JSON API) ──> DynamoDB
                         throttled at 20 req/s                                  TTL cleans up old tickets
CloudWatch alarms (errors, p95 latency) ──> SNS ──> my inbox
```

Things I had to get right:

- **No two people get the same number.** Ticket numbers come from a DynamoDB `ADD` on the queue's counter,
  which is atomic, so two phones scanning at the same second get 7 and 8, never 7 and 7.
- **A double tap on Next doesn't skip anyone.** The update that moves "now serving" is conditional on the
  number the counter last saw. If two taps (or two staff phones) race, the second one fails and the page
  just refreshes.
- **It cleans up after itself.** Tickets expire after 24 hours and idle queues after 30 days, using DynamoDB
  TTL. No cron job.
- **Keys.** The counter link and each ticket carry a random key. Only its SHA-256 hash is stored.
- **Cost.** Phones poll every 5 seconds while the page is visible and stop when it's in the background.
  A busy day of 100 customers is roughly 50,000 requests, inside the free allowance.

## Deploy it on AWS

Open **CloudShell** in the AWS console and run:

```bash
git clone https://github.com/FahadAsad10/queue-ticket && cd queue-ticket
bash scripts/deploy.sh you@example.com   # the email is optional, for error alarms
```

It prints the URL when it's done. To remove everything: `sam delete --stack-name queue-ticket`.

## Run the AWS version locally

```bash
pip install -r requirements-dev.txt
python scripts/local.py     # http://localhost:8000, DynamoDB is faked with moto
pytest -q                   # 11 tests, including the race on Next
```

## Files

```
src/queue_ticket/queue.py     estimates and the moving average (no AWS)
src/queue_ticket/store.py     DynamoDB: atomic numbers, conditional "next", TTL
src/queue_ticket/handler.py   HTTP routes
src/queue_ticket/static/      the page: counter, customer, TV and poster views
template.yaml                 everything on AWS, one SAM template
cloudflare/                   the same app as one Cloudflare Worker (TypeScript, D1, Cron Triggers)
```

QR codes are drawn with [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) (MIT).

## License

MIT
