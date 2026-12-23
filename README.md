# Queue Ticket

Let people wait for their turn somewhere else.

For a barber, a small clinic, a phone repair shop, the CAF office on a Monday morning. You put a QR code on the
door. People scan it, take a number on their own phone and go get a coffee. The page tells them how many people
are ahead and roughly how long, and it changes when it's their turn. You press **Next** at the counter.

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

## How it runs on AWS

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

## Deploy it

Open **CloudShell** in the AWS console and run:

```bash
git clone https://github.com/FahadAsad10/queue-ticket && cd queue-ticket
bash scripts/deploy.sh you@example.com   # the email is optional, for error alarms
```

It prints the URL when it's done. To remove everything: `sam delete --stack-name queue-ticket`.

## Run it locally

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
```

QR codes are drawn with [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) (MIT).

## License

MIT
