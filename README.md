# Vardan Audiology: server

Express API on MySQL or MariaDB, with PDF, Excel and backups. The screens are in the separate client repository.

## Start

Needs Node 20.11 or newer, MySQL or MariaDB (XAMPP is fine), and Chrome or Edge on this PC for PDFs.
Keep the two repositories side by side, in folders named `server` and `client`:

```
cd client
npm install
npm run build
cd ../server
npm install
npm run setup     # makes .env and the database
npm start         # http://localhost:4100, with the client included
```

If the client is somewhere else, set `CLIENT_DIST` in `.env` to its `dist` folder.
If MySQL has a password, `setup` stops with a message: fill in `DB_PASSWORD` in `.env` and run it again.
The first visit asks you to create the admin account. Then open **Settings > Numbering** to carry on from your old registers.

For development, run `npm run dev` here and in the client folder, and open http://localhost:5173.
`npm test` uses a separate database ending in `_test`, which it makes and removes.

## Rules shared with the client

`shared/audiology.js` (PTA, severity, slope, loss type) and `shared/billing.js` (totals, GST) are also in the client repository.
**Change both copies together.** `npm test` fails if they differ while the client folder is beside this one.
Have the audiologist confirm the cut-offs at the top of `shared/audiology.js`.

## Demo data

`npm run demo` adds 300 made-up patients with tests and bills, to try out searching, filters and pages.
`npm run demo:remove` deletes those patients again, **including anything you added to them**, and leaves your own patients alone.
Remove it before real use; the numbering then goes back to where it was, unless real records were added after it.

## Using it on other PCs

Clinic network: set `HOST=0.0.0.0` in `.env`, allow port 4100 in Windows Firewall, and open `http://<server PC>:4100`.

Internet: create the admin account first, put the app behind https, and set `COOKIE_SECURE=true`.
Use a database user with a password and access to this database only.

## Backups

One file per day in `data/backups`, refreshed hourly while the server runs, last 30 days kept.
Set `BACKUP_COPY_DIR` to also copy them to another disk. Backups hold patient data but not staff accounts.
