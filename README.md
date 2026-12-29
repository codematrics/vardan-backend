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

## Free online demo (Vercel)

The `demo` environment is an online copy with made-up data, on Vercel and a free MySQL. **Never put real patients in it.**

1. Fill in `.env.demo` (made by `npm run setup:demo`), then run `npm run setup:demo`, `npm run demo:online` and `npm run admin:demo`.
2. In Vercel, import this repository. `vercel.json` has the build settings. Add these environment variables with the values from `.env.demo`:
   `APP_ENV=demo`, `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_SSL`, `DB_CONNECTIONS`, `JWT_SECRET`, `COOKIE_SECURE=true`.
3. Put the backend's address in `vercel.json` of the client repository, then import that one too.

People open the client's address; it passes `/api` on to this server, so sign-in cookies work.
On Vercel the logo and signature are kept in the database as everywhere else, PDFs come from the browser's print window,
and there are no automatic backups and no restore.

## Branches and environments

| Branch | Environment | What it is for |
|---|---|---|
| `develop` | development | Daily work. New features come together here. |
| `staging` | staging | Trying a release before the clinic gets it. |
| `main` | production | What the clinic uses. Only tested code. |

1. Start from `develop`: `git switch develop`, `git pull`, `git switch -c feature/short-name`.
2. Commit, push the branch, and open a pull request into `develop`.
3. To release, open a pull request from `develop` into `staging` and try it there.
4. When it is right, open a pull request from `staging` into `main`.
5. Urgent fix: branch `hotfix/short-name` from `main`, merge it into `main`, then merge `main` back into `staging` and `develop`.

Merge releases with a merge commit, not a squash, so the three branches keep the same history.
GitHub Actions runs the tests on every pull request and on every push to these three branches.
A change that needs both repositories uses the same branch name in each; release the server first.

Each environment has its own settings file, database, port, sign-in and backups. None of the settings files go into git.

| | development | staging | production |
|---|---|---|---|
| Set up once | `npm run setup:dev` | `npm run setup:staging` | `npm run setup` |
| Run | `npm run dev` | `npm run start:staging` | `npm start` |
| Settings file | `.env.development` | `.env.staging` | `.env` |
| Database | `vardan_audiology_dev` | `vardan_audiology_staging` | `vardan_audiology` |
| Open | http://localhost:5173 | http://localhost:4102 | http://localhost:4100 |

For development, also run `npm run dev` in the client folder. Development and staging show a label at the top of every screen.
The clinic's PC should have its own copy of both repositories that stays on `main`.

`npm test` uses a separate database ending in `_test`, which it makes and removes.

## Rules shared with the client

`shared/audiology.js` (PTA, severity, slope, loss type) and `shared/billing.js` (totals, GST) are also in the client repository.
**Change both copies together.** `npm test` fails if they differ while the client folder is beside this one.
Have the audiologist confirm the cut-offs at the top of `shared/audiology.js`.

## Demo data

`npm run demo` adds 300 made-up patients with tests and bills to development (`npm run demo:staging` for staging). Production refuses it.
`npm run demo:remove` (or `demo:remove:staging`, `demo:remove:production`) deletes those patients again, **including anything you added to them**, and leaves your own patients alone.
Remove it before real use; the numbering then goes back to where it was, unless real records were added after it.

## Using it on other PCs

Clinic network: set `HOST=0.0.0.0` in `.env`, allow port 4100 in Windows Firewall, and open `http://<server PC>:4100`.

Internet: create the admin account first, put the app behind https, and set `COOKIE_SECURE=true`.
Use a database user with a password and access to this database only.

## Backups

One file per day in `data/backups`, refreshed hourly while the server runs, last 30 days kept.
Set `BACKUP_COPY_DIR` to also copy them to another disk. Backups hold patient data but not staff accounts.
