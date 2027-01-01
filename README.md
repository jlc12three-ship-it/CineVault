# CineVault
## Automatic film matching

CineVault cleans release labels from filenames and checks exact titles, known series numbers, official alternative titles, spelling differences and reordered words. It uses runtime, embedded titles and release years to corroborate the match. Runtime counts as close within two minutes either side. If two plausible versions still fit, the film goes to Match review.

CineVault can read title text from frames when the file and metadata leave a match uncertain. On Windows, it can also compare scenes at 5, 15 and 25 minutes with an already identified copy in the selected library. That comparison requires three distinct matching frames and uses local files. Different cuts or timing offsets can leave a file in review.

Use **Settings → Film and TV matching → Retry film matches** to revisit unmatched films.
