# Plumage vocabulary: the words to use when you ask an agent for something

Find the result you want below. Each section says what to put in the prompt, how you'll know it worked, and the words
an agent reads the same way you do. You don't need all of it: one right word and an album name or date beat a paragraph.

Commands are written without their prefix: `status` means `npm run plumage -- status`. The [README](../README.md) shows
each one in use.

## Name the birds in my photos

- **Put in the prompt:** the album or the date, the eBird checklist if there is one, the place if there isn't, and any
  bird you're already sure of.
- **Done means:** `apply --dry-run` lists the captions and coordinates you expect, then `apply` writes them with no
  failures. The reply lists any frame nobody could name.
- **Example:** "Tag the album 'Spring walk' against checklist [paste its link]. Look at every frame, leave out any bird
  you can't name, and show me the dry run before you write anything."

Words:

- **walk**: one outing: its eBird checklist, its Photos album, or both, joined by `walk`. You might say: "bird walk";
  "outing"
- **checklist**: your eBird list for a walk. It gives the place and the candidate species. Give its address or its S
  number. You might say: "my eBird list"
- **candidate species**: the birds on all the checklists imported for that day, except Merlin lists, so
  some can be from another walk. They break ties and never outrank a mark you can see.
- **encounter**: frames taken close together, 60 seconds apart at most unless you set `--gap`. It can hold more than one
  species. You might say: "burst"; "the same bird"
- **frame**: one photo, named by its file, such as DSC00010.
- **sheet**: a page of a dozen frames, each cropped to where the camera focused if the photo records it. `prepare`
  makes them. You might say: "contact sheet"; "thumbnails"
- **look closer**: `look` renders a whole frame, or a crop around a point, when a sheet doesn't settle it. You might say:
  "zoom in"
- **field mark**: something visible that tells one species from another, such as a broken white eye ring.
- **confidence**: high, medium or low, saved with each name. Say which level you want to check yourself.
- **off the checklist**: a bird named in a photo but missing from that day's checklists. It's flagged for review.
- **description**: the text Plumage writes on the photo: species, sex, place and notes. Photos shows it as the caption.
  You might say: "tag"; "caption"
- **automatic identification**: Not here yet. Plumage makes the sheets and writes the names back; a person or an agent
  looks at the sheets in between.
- **camera clock correction**: Not here yet. If the camera's clock was wrong, its photos can match no checklist, or the
  wrong one, so say how far off it was. You might say: "the time is wrong on my camera"

## Put photos on an eBird checklist

- **Put in the prompt:** the checklist, which frames or how many for each species, and whether you've already added some.
- **Done means:** the photos show on the checklist's live page, and `posted` has recorded them.
- **Example:** "Pick the best two photos of each species for checklist [paste its link], leave out what's already posted, then
  pack those frames and show me the sheet. I'll add them to eBird myself."

Words:

- **pack**: gather chosen photos at full size in one folder, named by species, with a sheet to approve. It doesn't upload.
- **posted**: recorded as seen on the checklist's live page, so the next pack leaves it out. You might say: "already
  uploaded"
- **media page**: the page on eBird where you add photos to a checklist.
- **group walk** and **solo list**: a checklist with several observers, and one with only you. On a day with a group walk,
  photos go on the group's list.
- **own outing**: a solo list from a separate trip on a group-walk day. Say so, or `pack` refuses it.
- **Merlin list**: a list saved by the Merlin app. It isn't a walk, so photos never go on it.
- **automatic upload**: Not here yet. eBird checks for bots and photos there are public, so a person adds them in a
  signed-in browser. You might say: "post them for me"

## Fix a wrong bird

- **Put in the prompt:** the frame or date, the name it has now, the right name, and the mark that decides it.
- **Done means:** `correct --dry-run` lists only the photos you meant, and afterwards the photo's description and the
  database agree.
- **Example:** "DSC00010 to DSC00014 on 2026-08-23 are Scarlet Tanager, not Summer Tanager: the wings are black. Fix them
  and rewrite the notes."

Words:

- **correct**: change a name in Photos and the database together. You might say: "relabel"; "that's the wrong bird"
- **notes**: the lines saying why it's that species. Replace them with the name, or they keep defending the old one.
- **scientific name**: the Latin name. A bird that isn't on the checklist needs it.
- **qualifier**: the words after the species that give its sex or plumage, such as "Mixed flock".
- **location**: the named place on a photo, with its coordinates. `apply` writes it, from the checklist's hotspot, phone
  photos from the same day, or you. You might say: "where I was"
- **moving a photo to another place**: Not here yet. `correct` changes the name and notes, not the location.
- **hotspot**: eBird's named public birding place.
- **UUID**: the ID Photos gives each photo. Use it when two photos share a file name, because cameras reuse numbers.

## Edit a photo to share

- **Put in the prompt:** the photo, how tight to crop, what looks wrong (dark, cold, soft, tilted), and where it's going.
- **Done means:** you've seen before and after side by side and approved one edit, and the original hasn't changed.
- **Example:** "Edit the photo I've selected in Photos: crop to about a third of the frame around the bird, lift the
  shadows a little, keep the color natural, and show me before and after."

Words:

- **review**: edit one picked photo on a duplicate, compare, and add it to Photos when approved. You might say: "touch it
  up"
- **original**: the photo in your library. Plumage never edits it; every try starts again from it.
- **approve**: add one numbered edit to Photos as a new photo. You might say: "save that one"
- **Edited Copy**: the keyword on an approved edit, so you can tell it from the original.
- **crop**: the point to center on and how much of the width to keep; 0.3 is 30%. You might say: "zoom in on the bird"
- **aspect**: the shape of the crop, such as 4:5 for a tall post.
- **tone**: lifts the shadows. You might say: "too dark underneath"
- **exposure**: makes the whole photo lighter or darker, in stops of light. You might say: "brighter"
- **highlights**: pulls very bright areas down. You might say: "the white is blown out"
- **warmth**: below 0 is cooler, above is warmer. You might say: "too yellow"; "too blue"
- **straighten**: turn the photo up to 15 degrees either way.
- **background removal**: Not here yet. Plumage crops and adjusts; it never paints anything in or out.

## Choose my best photo of each bird

- **Put in the prompt:** which species, and what "best" means to you: sharpest, closest, or most natural pose.
- **Done means:** `picks` lists one photo for each species you asked about, and names none with more than one.
- **Example:** "Update the species albums, then list the birds that still have no pick, most photos first."

Words:

- **species album**: one Photos album for each bird, in the **Bird Species** folder. `species-albums` keeps them current.
- **pick**: your chosen photo of a species. You might say: "favorite"; "the best one"
- **Website Pick**: the keyword that marks a pick on a Mac. On an iPhone, use the **Website Picks** album instead.
- **smart album**: Not here yet. Photos can't make one from a script, so these are ordinary albums.
- **automatic best shot**: Not here yet. Plumage doesn't score sharpness or pose; you or an agent choose.

## See what I've photographed and what's left

- **Put in the prompt:** the dates, species or place you care about, and whether you want a count or a list.
- **Done means:** the numbers match `status`, or `survey` for what still needs a name.
- **Example:** "How many species have I photographed, and which dates still have photos with no name?"

Words:

- **database**: Plumage's own file of species, places and photos. The descriptions in Photos are the lasting record.
- **rebuild**: make the database again from those descriptions. It can't bring back the record of posted photos. You might
  say: "I lost the database"
- **sighting**: the photos of one bird or group, under one ID.
- **survey**: the list of dates with photos still to name. You might say: "the backlog"
- **banding code**: eBird's four-letter short name for a species, such as NOCA.
- **life list**: Not here yet. Plumage counts birds you photographed; eBird keeps the list of birds you've seen.

## Change Plumage itself

- **Put in the prompt:** the command, what it does now, what it should do, and an example with made-up names and IDs.
- **Done means:** a test that fails without the change, then `npm run typecheck`, `npm test` and `npm run privacy-check`
  all pass.
- **Example:** "`picks` should also print how many photos each species has. Add a test with the fake library, and don't
  use real place names."

Words:

- **dry run**: `--dry-run` shows what would be written and writes nothing. `apply`, `correct`, `posted`, `species-albums`
  and `rebuild-db` have it. You might say: "just show me first"
- **manifest**: the file `prepare` writes, listing the day's encounters and frames. `apply` reads it.
- **Full Disk Access**: the macOS permission your terminal needs to read the Photos library.
- **doctor**: checks the library, the database and the keys. Run it first when nothing works.
- **privacy check**: looks for anything identifying in the files git tracks. This repo is public, so use zeros for IDs.
