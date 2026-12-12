# 🐺 Wolf: golf betting game scorekeeper

A mobile-friendly web app for scoring **Wolf**. It's plain HTML/CSS/JS with no build step and no server, so it runs free on GitHub Pages and works offline on the course.

## Features
- **Find a course by GPS or name:** pulls the scorecard (tees with course rating and slope, plus par, stroke index and yardage for each hole) from [OpenGolfAPI](https://opengolfapi.org). It's free and needs no API key, but covers US courses only. You review the imported card before saving, and you can still enter any course by hand.
- **Players and handicaps:** adding a player, renaming one or changing a handicap index saves for everyone immediately (no save button). Each handicap change is kept in the player's handicap history. Players added during round setup are saved when the round starts.
- **Photos:** tap a player (Players screen) to add a photo from the camera or library. It's cropped to a small square on the phone and shared with everyone; photos show on the hole screen, standings, Stats and player lists. Players without one show their initials.
$1 the Stats screen ranks everyone by money won, with rounds, average net and wolf record. Tap a player for their record, handicap history and round-by-round scores (gross, net, points, $).
- **Courses:** save courses with par, stroke index per hole, and rating/slope for each set of tees.
- **Handicaps:** course handicap from index, slope and rating (full handicap), played off the low handicap by default. Strokes go on holes by stroke index (9-hole rounds supported).
- **Wolf rotation:** set the order or randomize it. Tee order is shown each hole. On leftover holes (17 and 18 with four players) the last-place player is the wolf, and you can override the wolf on any hole.
- **Wolf's call:** pick a partner, go Lone Wolf, or go Blind Wolf. Best net ball decides the hole automatically.
- **Points and money:** point values and $/point are configurable, with optional carryovers on tied holes. The standings show each player's net $ and the fewest payments to settle up.
- **Scorecard, standings, wolf records, history** of finished rounds, and a **Share** button that sends the results to a group text.
- 3 to 5 players.

Data is stored in the browser's localStorage **on the scorekeeper's phone**. It isn't synced between devices.

## Host it on GitHub Pages (free)
1. Create a new **public** repo on GitHub, e.g. `wolf`.
2. Upload these files to the root of the repo (drag and drop them on the GitHub web page works):
   `index.html`, `app.js`, `styles.css`, `sw.js`, `manifest.webmanifest`, `.nojekyll`, and the `img/` and `fonts/` folders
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
| Wolf + Partner Win | 2 each |
| Opponents Beat Wolf Team | 3 each |
| Lone Wolf Wins | 4 |
| Lone Wolf Loses | 1 to each opponent |
| Blind Wolf Wins | 4 |
| Blind Wolf Loses | 0 |

Also by default: tied holes carry over, the wolf keeps rotating on the leftover holes, and the wolf tees off last.

At the end, every player settles the points difference with every other player at the $/point rate. All of these values can be changed per round under **Game settings**.

## Shared data and live rounds
No accounts or tokens. Data is kept in a free Firebase Realtime Database.

- **Shared library:** players, photos, handicaps (and their history), courses and finished rounds are shared with everyone who opens the app, no group needed. Every phone loads them on startup and saves changes straight back.
- **Groups are only for live rounds:** a group code lets several phones follow and score the same round in real time.
- **Organizer:** open **Group → Start a group**. The app makes a 6-letter code (e.g. `XA73EB`). Tap **Invite** to text the code and a join link.
- **Everyone else:** open the link, or go to **Group → Join a group** and type the code. A link copied or shared while a round is in progress joins the group *and* that round in one tap; a plain group link also drops you into the round if exactly one is in progress.
- **Live rounds:** a round started by anyone in the group is shared automatically. Others see it under **Live rounds** on the home screen and tap **Join**. Any phone can enter calls and scores. Each score is saved to its own cell, so two people entering scores at once don't overwrite each other. Changes appear on the other phones within a second or two. Edits made without signal send when it returns.
- **Courses:** saving a course (found by GPS/name or entered by hand) shares it with everyone. Delete from the Courses list or the course screen removes it for everyone.
- **Finishing:** finishing on any phone saves the round to the shared results (and Stats), updates the players' handicaps and closes the round on the other phones.

**Privacy:** anyone who opens the app can read and change the shared players, courses and results. Live rounds need the group's code; codes can't be listed or browsed.

The shared library is stored under `groups/SHARED/` (set by `LIBRARY` in `app.js`): `players/<id>` (name, handicap index, `photo` as a small JPEG, `history/<time>` of index changes), `courses/<id>` (tees, ratings, par, stroke index, yardages), `results/<roundId>` (final scores, points and $ per player, hole by hole). Each group's live rounds are under `groups/<CODE>/`: `meta` (name) and `live/<date>_<roundId>`.

### One-time database setup (app owner)
1. Go to <https://console.firebase.google.com>, **Create a project** (any name; Analytics off). The free Spark plan is enough.
2. **Build → Realtime Database → Create database**, pick a US location, start in **locked mode**.
3. On the **Rules** tab, replace the rules with this and **Publish**:
   ```json
   {
     "rules": {
       "groups": {
         "$code": {
           ".read": "$code.matches(/^[A-HJKMNP-Z2-9]{6}$/)",
           ".write": "$code.matches(/^[A-HJKMNP-Z2-9]{6}$/)"
         }
       }
     }
   }
   ```
4. Copy the database URL shown on the **Data** tab (like `https://<project>-default-rtdb.firebaseio.com`) into `FIREBASE_URL` near the top of `app.js`, and push.

The URL isn't a secret; the rules decide what's allowed. The free plan allows 1 GB stored, 10 GB downloaded a month and 100 phones connected at once, which is far more than a golf group uses.

## Credits
- Wolf illustration: supplied by the group; recolored for the app.
- Course data © OpenStreetMap contributors (ODbL 1.0) via [OpenGolfAPI](https://opengolfapi.org/attribution). The app shows this attribution wherever imported data appears.
- Fonts: Barlow Condensed and Inter, both under the SIL Open Font License (see `fonts/OFL.txt`).

## Run locally
Open `index.html` in a browser, or serve the folder with any static server (the service worker only runs over https/localhost).
