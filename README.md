# Plumage

Identify the birds in your Apple Photos library, write species and location
metadata back into each photo, and keep a sighting database — grounded in your
own eBird checklists.

Your camera knows when a photo was taken. Your eBird checklist knows what you
saw that morning and exactly where you stood. Plumage joins the two, so a
photo from a bird walk is identified against the 59 species you actually
recorded rather than against every bird in North America.

macOS only — it reads the Photos library directly.

[docs/vocabulary.md](docs/vocabulary.md) lists the words to use when asking an agent for a change.
Keep it true in any PR that renames, adds
or removes something it names.

## What it does

- **Identifies** birds in your photos, using the day's eBird checklist as a
  prior when one exists.
- **Writes back** to Photos: a species description on each photo, plus GPS
  coordinates. Most cameras have no GPS receiver; the checklist hotspot
  supplies real coordinates so the photos become searchable by place.
- **Keeps a sighting database** of species, locations, and encounters.
- **Rebuilds that database from Photos** if you ever lose it. The descriptions
  in your library are the durable record.

## Install

Requires Node 22+ and macOS.

```bash
git clone https://github.com/lexabu/plumage.git
cd plumage
npm install
cp .env.example .env    # optional — every value has a sensible default
```

Grant your terminal **Full Disk Access** (System Settings → Privacy & Security)
so it can read the Photos library, then check everything is wired up:

```bash
npm run plumage -- doctor
```

## Use

```bash
# Rebuild the sighting database from descriptions already in your library
npm run plumage -- rebuild-db

# Record a bird walk: its checklist (id or URL), its album, or both.
# Name both later and the two are joined.
npm run plumage -- walk --checklist https://ebird.org/checklist/S000000000 --album "Spring walk"

# Group a day, or every day in an album, into encounters and render sheets
npm run plumage -- prepare --date 2026-08-23 --prefix DSC
npm run plumage -- prepare --album "Spring walk"

# Look closer at frames the sheets do not settle: whole, or 500 px around a point
npm run plumage -- look --date 2026-08-23 DSC00010 DSC00020@0.4,0.6,500

# Write reviewed identifications back to Photos
npm run plumage -- apply --date 2026-08-23

# Gather your best tagged photos to add to the checklist
npm run plumage -- pack S000000000 DSC00012 DSC00031

# After uploading them and checking the live page, record them
npm run plumage -- posted S000000000 DSC00012 DSC00031

# Crop to 30% of the frame around the bird, and lift the shadows
npm run plumage -- edit in.jpeg out.jpeg 0.5,0.4,0.3 --tone 1.2

# Edit the photo selected in Photos, on a duplicate, and add it once approved
npm run plumage -- review start
npm run plumage -- review edit <uuid> 0.5,0.4,0.3 --exposure 0.3 --warmth=-0.1
npm run plumage -- review approve <uuid> --edit 1
npm run plumage -- review progress

# One Photos album per species, then see which photo you picked for each
npm run plumage -- species-albums
npm run plumage -- picks

# Where things stand
npm run plumage -- status
```

`prepare` writes a manifest and contact sheets: every frame, a dozen to a sheet,
each cropped to where the camera focused (Sony bodies record it; other photos
show whole). `apply` reads the manifest plus `<date>-ids.txt` and writes
descriptions and GPS to Photos. Identification sits between the two, one line
per bird:

```
// frames | species | sex | confidence | note
#5 | Ruby-crowned Kinglet | unknown | high | Broken white eye ring.
DSC00010..DSC00014, DSC00020 | Northern Cardinal | female | high | Red bill.
DSC00031 | Snowy Egret (Egretta thula) | unknown | high | Yellow feet.
```

`#5` is a whole encounter. A species on the day's checklist needs only its
common name; any other needs the scientific name too, and is flagged. Leave a
frame out when you cannot name the bird. `apply --dry-run` lists every caption
and coordinate it would write. `apply` refuses names saved before the latest
`prepare`, and asks for a place when an encounter is outside every checklist.

Photos belong on the checklist of the walk they were taken on. `pack` refuses a
list saved by the Merlin app, and a solo list on a day that has a group walk;
`--own-outing` allows the solo list when it was a separate trip. Lists imported
before this check need one `ebird import` to be recognized as Merlin's.

`pack` also refuses a frame that was not tagged against the checklist or whose
species is not on it. It writes full-size copies, with any edits made in Photos
and without the captions, to `work/<checklist>/upload/`,
named by species, and a sheet to approve. The last pack's folder is moved to
`work/<checklist>-old-do-not-upload/`, never deleted, so photos you edited there
are kept; delete it when you no longer need it. `pack` does not upload: eBird has a bot
check, and photos there are public. Add them on the checklist's media page in a
signed-in browser.

Once the checklist's live page shows them, `posted` records each photo, its
species and the time in `posted-photos.jsonl`. `pack` then leaves those photos
out and says how many. `posted` needs the checklist the photo is tagged for. Photos are matched by their Photos UUID, since file names
repeat. When two photos on a checklist share a name, or one has none, give
`pack` and `posted` the UUID in place of the frame. For photos you checked
earlier, use `--read-back 2026-08-23`.

`species-albums` fills a `Bird Species` folder in Photos with one album per
species. The folder is Plumage's: a photo tagged as another bird leaves an album
named for this one, and untagged photos you add stay. After that, `apply` and `correct` keep it current. They are ordinary
albums: Photos cannot create smart albums from a script, and smart albums do not
sync to iPhone. To pick the best photo of a bird, give it the keyword
`Website Pick`, or on iPhone add it to the `Website Picks` album in that folder.
`picks` lists them and names any bird with more than one.

If you already mark picks with your own keyword, set `PLUMAGE_PICK_KEYWORD` to it.
For a species that has one, `picks` then ignores `Website Pick`. A photo and its
duplicate count as one pick. If both are marked alike, the one with the keyword
`Edited Copy` is listed; two marked edits are both listed, so you can choose.

`review` edits one picked photo at a time. **Every edit is made on an exported
duplicate, never on the photo in your library.** `review start` exports the
camera original of the photo selected in Photos. `review edit` crops and adjusts
that file and draws before and after side by side; run it again to try something
else, always from the original. `review approve` adds the edit you name to
Photos as a new photo with the original's date and the keyword `Edited Copy`,
then checks that the original's last edit, date, place, title, caption, keywords
and albums did not change. If Photos never confirms an import, that edit is not
tried again: the command says what to look for. The new photo is a finished JPEG:
Photos' own sliders cannot reopen the edit, but its settings are kept in
`work/review/`. It has no caption or location. `review note` and
`review wrong-bird` save your words to `review-log.jsonl`, and `review list`
names each approved file. Nothing is ever deleted or reverted.

`review progress` shows how many birds are done and which is next, so you can stop
and go on at any time. A bird is done when one photo has your keyword and that
photo has one edit, made by `review` or in Photos. The keyword can stay on the
original. Pass `--keyword` once for each keyword to check, or set
`PLUMAGE_PICK_KEYWORD`. `review export <folder> --keyword <word>` saves the
finished photo of each bird as `<bird-name>.jpg`, without place, caption or
camera data. The folder must be empty. It prints the original's file name and
photo ID, and lists the birds it left out because they are not done.

| Adjustment | Range | Effect |
|---|---|---|
| `--straighten` | -15 to 15 | Degrees clockwise |
| `--exposure` | -2 to 2 | Stops of light |
| `--contrast` | -1 to 1 | |
| `--tone` | 1 to 2 | Lifts shadows |
| `--highlights` | 0 to 1 | Pulls bright areas down |
| `--warmth` | -1 to 1 | Below 0 is cooler |
| `--color` | 0 to 2 | 1 is unchanged |
| `--sharpness` | 0 to 2 | 1 is the usual light sharpening |

Useful flags on `prepare`:

| Flag | Effect |
|---|---|
| `--prefix DSC` | Only photos whose original filename starts with this. Repeatable. |
| `--gap N` | Seconds between frames that starts a new encounter. Default 60. |
| `--export-missing` | Pull iCloud-only originals down through Photos. |
| `--undescribed-only` | Skip photos that already have a description. |

## How identification works

Photos are grouped into **encounters** by capture time — a burst of forty
frames of one bird is one identification, not forty. That is also the unit a
sighting id names.

Clustering is on time alone and does not assume one species per encounter: the
camera swings between subjects and ponds hold mixed flocks. Every frame is on a
sheet, so look at all of them, and split a mixed encounter by naming frames.

A checklist supplies a **candidate species list**, a location, and official
four-letter banding codes. It is a prior, never ground truth — a checklist
records what you *logged*, not what is in the frame, and birds get
photographed without being entered. An identification outside the candidate
list is flagged for review rather than overridden.

**A prior must never outrank a field mark you can see.** The failure looks like
this, from a real note this tool wrote:

> *"showing contrast between bright red body and darker wings — large pale bill
> and Texas April location favor Summer Tanager over Scarlet Tanager."*

The diagnostic mark was observed and then argued away on range. It was a
Scarlet Tanager: males are scarlet with jet-black wings and tail, while Summer
Tanager males are uniformly rosy-red with no wing contrast. Range and checklist
priors break ties between candidates that look alike; they do not overrule
plumage that rules one out. When a note starts explaining why the visible
evidence should be discounted, that is the tell.

Fix one with `plumage correct`, which updates Photos and the database together
and rewrites the notes — a note written for the wrong species usually carries
the reasoning that caused the error.

**eBird is optional.** Checklists only exist for sanctioned walks, which are a
minority of birding days. Without one, location comes from the location
registry, from GPS triangulation against phone photos taken the same day, or
from you — and is remembered either way.

## Your data stays yours

The repository holds code and docs. Everything identifying lives in
`~/.config/plumage/` or your environment:

| | |
|---|---|
| `database.json` | your sightings |
| `checklists.json` | imported checklists — submission ids reveal where you were |
| `posted-photos.jsonl` | photos already on eBird, one per line, only ever added to; nothing can rebuild it |
| `walks.md` | which checklist goes with which album, in a table between two `plumage:walks` markers |
| `ebird-taxonomy.json` | cached taxonomy |
| `review-log.jsonl` | what you said about each edit, and corrected bird names; only ever added to |
| `work/` | manifests, contact sheets, identifications and edits |

`npm run privacy-check` scans tracked files for anything identifying. It
derives the terms it searches for from that local data rather than hardcoding
them, so the checker cannot itself become the leak. It runs in CI.

## Configuration

All optional. See `.env.example`.

| Variable | Default |
|---|---|
| `PLUMAGE_CONFIG_DIR` | `~/.config/plumage` |
| `PLUMAGE_DB_PATH` | `<config dir>/database.json` |
| `PLUMAGE_PICK_KEYWORD` | none |
| `PLUMAGE_WALKS` | `<config dir>/walks.md` |
| `PLUMAGE_PHOTOS_LIBRARY` | `~/Pictures/Photos Library.photoslibrary` |
| `PLUMAGE_ALBUM` | none |
| `EBIRD_API_KEY` | none — checklist grounding is additive |
| `EBIRD_DISPLAY_NAME` | none |
| `ANTHROPIC_API_KEY` | none |

A free eBird key takes a minute: <https://ebird.org/api/keygen>

## Notes from the field

Things that cost real time to discover:

- **AppleScript's `return` emits CR, not LF.** Descriptions written that way
  are CR-separated. Splitting on `\n` alone collapses one into a single line
  and silently discards the location and notes.
- **Photo filenames are not unique.** Cameras reuse frame numbers when the
  counter rolls over, so the same filename can name two different birds years
  apart. Every write targets the Photos asset UUID.
- **Camera clock corrections must be applied before checklist matching.** A
  camera with a wrong clock matches nothing, and the miss looks exactly like a
  day with no checklist.
- **Both sides of a time match are local wall-clock.** Photo EXIF is local to
  the camera; eBird's `obsDt` is local to the hotspot. Converting either to UTC
  shifts them relative to each other.

## License

MIT
