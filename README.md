# 🐺 Wolf: golf betting game scorekeeper

A mobile-friendly web app for scoring **Wolf**. It's plain HTML/CSS/JS with no build step and no server, so it runs free on GitHub Pages and works offline on the course.

## Features
- **Find a course by GPS or name:** pulls the scorecard (tees with course rating and slope, plus par, stroke index and yardage for each hole) from [OpenGolfAPI](https://opengolfapi.org). It's free and needs no API key, but covers US courses only. You review the imported card before saving, and you can still enter any course by hand.
- **Courses:** save courses with par, stroke index per hole, and rating/slope for each set of tees.
- **Handicaps:** course handicap from index, slope and rating, with an allowance % and an option to play off the low handicap. Strokes go on holes by stroke index (9-hole rounds supported).
- **Wolf rotation:** set the order or randomize it. Tee order is shown each hole. On leftover holes (17 and 18 with four players) the last-place player is the wolf, and you can override the wolf on any hole.
- **Wolf's call:** pick a partner, go Lone Wolf, or go Blind Wolf. Best net ball decides the hole automatically.
- **Points and money:** point values and $/point are configurable, with optional carryovers on tied holes. The standings show each player's net $ and the fewest payments to settle up.
- **Scorecard, standings, wolf records, history** of finished rounds, and a **Share** button that sends the results to a group text.
- 3 to 5 players.

Data is stored in the browser's localStorage **on the scorekeeper's phone**. It isn't synced between devices.

## Host it on GitHub Pages (free)
1. Create a new **public** repo on GitHub, e.g. `wolf`.
2. Upload these files to the root of the repo (drag and drop them on the GitHub web page works):
   `index.html`, `app.js`, `styles.css`, `sw.js`, `manifest.webmanifest`, `group.json` (once created), `.nojekyll`, and the `img/` and `fonts/` folders
3. In the repo, go to **Settings → Pages → Build and deployment**, set Source to **Deploy from a branch**, Branch to **main** and folder **/ (root)**, then click **Save**.
4. After a minute the app is live at `https://<your-username>.github.io/wolf/`.

Or from a terminal in this folder:
```bash
git init && git add . && git commit -m "Wolf app"
git branch -M main
git remote add origin https://github.com/<your-username>/wolf.git
git push -u origin main
```

## Use it like an app
Open the URL on your phone. On iPhone, tap **Share → Add to Home Screen** in Safari. On Android, use the Chrome menu and pick **Add to Home screen** or **Install app**. It opens full-screen and keeps working without signal after the first load.

## Default scoring
| Outcome | Points |
|---|---|
| Wolf + partner win | 2 each |
| Opponents beat wolf + partner | 3 each |
| Lone Wolf wins | 4 |
| Lone Wolf loses | 1 to each opponent |
| Blind Wolf wins | 6 |
| Blind Wolf loses | 2 to each opponent |

At the end, every player settles the points difference with every other player at the $/point rate. All of these values can be changed per round under **Game settings**.

## Shared data, group password and live rounds
The app is public; the group's data is not. Players, handicaps, results and rounds in progress live in the **private** repo `nharris-HEC/wolf_data`:

| File | One row per |
|---|---|
| `data/players.csv` | player: the shared directory and current handicap index |
| `data/rounds.csv` | round: date, course, tees, players, $/point |
| `data/results.csv` | player per round: gross, net, points, $ won or lost, wolf record |
| `data/holes.csv` | player per hole: gross, strokes, net, role, wolf's call, points |
| `live/<date>_<id>.json` | round in progress, shared between phones |

**Group password.** `group.json` in this repo holds a GitHub token for `wolf_data`, encrypted with the group password (PBKDF2-SHA256, 600,000 iterations, AES-GCM). Each phone enters the password once (**Group** screen) and keeps the decrypted token on the phone only. Use a passphrase of three or four random words; capitals and extra spaces don't matter.

**Organizer setup (once, and again when the token expires or the password changes):**
1. GitHub → Settings → Developer settings → Fine-grained tokens → **Generate new token**. Repository access: *Only select repositories → wolf_data*. Permissions: **Contents → Read and write**.
2. In the app: **Group → Organizer: set up or change the password**. Paste the token, choose the password, tap **Create group key**.
3. Tap **Save on GitHub** and commit `group.json` to `main`. Other phones can unlock a minute later.

To lock someone out, revoke the token on GitHub and repeat these steps with a new password.

**Live rounds.** A round started on an unlocked phone is shared automatically. Other unlocked phones see it under **Live rounds** on the home screen and tap **Join**. Any phone can enter calls and scores; edits merge cell by cell, so two people entering different scores at once both land. Phones check for changes every 8 seconds while the app is open, and edits made without signal send when it returns. Finishing the round on any phone saves it to the log once and closes it on the others.

**Saving.** Finished rounds and handicap changes go to the **Save Wolf data** GitHub Action in `wolf_data` (`repository_dispatch`), which updates the CSVs and commits them. Saving the same round again replaces its rows.

## Credits
- Wolf illustration: supplied by the group; recolored for the app.
- Course data © OpenStreetMap contributors (ODbL 1.0) via [OpenGolfAPI](https://opengolfapi.org/attribution). The app shows this attribution wherever imported data appears.
- Fonts: Barlow Condensed and Inter, both under the SIL Open Font License (see `fonts/OFL.txt`).

## Run locally
Open `index.html` in a browser, or serve the folder with any static server (the service worker only runs over https/localhost).
