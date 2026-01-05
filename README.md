# MusicBrainz Lookup Plugin for Obsidian

Sync album metadata from MusicBrainz directly into your Obsidian notes.

## Features

- Fetch metadata for music releases using MusicBrainz IDs (MBIDs)
- **Supports both release IDs and release group IDs** — use whichever you prefer
- **No API key required** — MusicBrainz is a free, open database
- Support for multiple target folders
- Customizable field mappings with toggles for each field
- Smart data transformations:
  - **Artist, Label, Genres** → Obsidian wiki-links (`[[Name]]`)
  - **Track list** → formatted with track numbers and durations
  - **Release date** → as provided by MusicBrainz
- Sync individual notes or batch sync all target folders
- Rate-limited API calls (1 request/second per MusicBrainz requirements)

## Setup

1. Install the plugin
2. Go to **Settings → MusicBrainz Lookup**
3. Configure your target folders (default: "Albums")
4. Customize field mappings as needed

## Usage

### Note format

Your notes need a MusicBrainz ID (MBID) in the frontmatter. **Release group IDs are recommended** as they have better genre data:

```yaml
---
# Recommended: release group ID (the album concept)
mbid: 6108f476-9960-3435-b7de-f6f1105a1c04
---
# OK Computer
```

You can also use a specific release ID if needed:

```yaml
---
# Alternative: release ID (specific edition)
mbid: a7ab5700-82f0-3a30-8d01-ee8a88ccd9ba
---
# OK Computer
```

### Finding MBIDs

The MBID can be found in any MusicBrainz URL:
- Release: `https://musicbrainz.org/release/a7ab5700-82f0-3a30-8d01-ee8a88ccd9ba`
- Release group: `https://musicbrainz.org/release-group/6108f476-9960-3435-b7de-f6f1105a1c04`

You can search for releases at [musicbrainz.org](https://musicbrainz.org/search).

### How release group lookups work

The plugin tries to look up the MBID as a **release group first** (since that's the recommended format). When it finds a release group, it will:

1. Fetch genre information from the release group (which typically has better genre data)
2. Automatically select the best specific release from the group, prioritizing:
   - **Digital Media** format (most likely to have complete metadata)
   - **XW (Worldwide)** or **US** release area
   - **Official** release status
3. Fetch full details from that release (tracks, labels, etc.)

This approach gives you the best of both worlds: comprehensive genre data from the release group, and detailed release information from a specific edition.

If the MBID isn't a release group, the plugin falls back to treating it as a direct release ID.

### Commands

- **Sync all notes from MusicBrainz**: Syncs all notes in your target folders that have an MBID
- **Sync current note from MusicBrainz**: Syncs only the currently open note

### After syncing

Your note frontmatter will be updated with the configured fields:

```yaml
---
mbid: a7ab5700-82f0-3a30-8d01-ee8a88ccd9ba
title: OK Computer
artist:
  - "[[Radiohead]]"
release_date: "1997-05-21"
country: GB
label:
  - "[[Parlophone]]"
type: Album
format: CD
track_count: 12
tracks:
  - "1. Airbag (4:44)"
  - "2. Paranoid Android (6:23)"
  - "3. Subterranean Homesick Alien (4:27)"
  - "4. Exit Music (For a Film) (4:24)"
  - "5. Let Down (4:59)"
  - "6. Karma Police (4:21)"
  - "7. Fitter Happier (1:57)"
  - "8. Electioneering (3:50)"
  - "9. Climbing Up the Walls (4:45)"
  - "10. No Surprises (3:48)"
  - "11. Lucky (4:19)"
  - "12. The Tourist (5:24)"
genres:
  - "[[alternative rock]]"
  - "[[art rock]]"
  - "[[electronic]]"
mb_url: https://musicbrainz.org/release/a7ab5700-82f0-3a30-8d01-ee8a88ccd9ba
---
```

## Settings

### Target folders
The folders containing your album notes. Enter one folder path per line. Default: `Albums`

Example:
```
Albums
Music/Vinyl
```

### MusicBrainz ID property
The frontmatter property name containing the MusicBrainz ID. Default: `mbid`

Supports both release IDs and release group IDs — the plugin will automatically detect which type you're using.

### Field mappings
Configure which MusicBrainz fields to sync and what property names to use in your notes. Toggle fields on/off and customize the property names.

Available fields:
| Field | Description | Default property |
|-------|-------------|------------------|
| Title | Release title | `title` |
| Artist(s) | Artist credits as wiki-links | `artist` |
| Release date | Release date | `release_date` |
| Country | Release country code | `country` |
| Label(s) | Record labels as wiki-links | `label` |
| Catalog number | Label catalog numbers | `catalog_number` |
| Barcode | UPC/EAN barcode | `barcode` |
| Status | Release status (Official, etc.) | `status` |
| Release type | Album, EP, Single, etc. | `type` |
| Format | CD, Vinyl, Digital, etc. | `format` |
| Track list | Full tracklist with durations | `tracks` |
| Track count | Number of tracks | `track_count` |
| Genres | Genre tags as wiki-links | `genres` |
| MusicBrainz release URL | Link to the specific release | `mb_url` |
| MusicBrainz release group URL | Link to the release group | `mb_release_group_url` |

## Rate limiting

MusicBrainz requires all API users to limit requests to **1 per second**. This plugin respects this limit by waiting 1.1 seconds between requests.

For release group IDs (recommended), the plugin makes 3 API calls per note:
1. Release group lookup (for genres)
2. Browse releases in group (to find the best edition)
3. Release details (for tracks, labels, etc.)

This means each note takes ~3-4 seconds to sync. Direct release IDs only need 1 API call (plus one more if the release group lookup fails first).

## Development

```bash
# Install dependencies
npm install

# Build for development (watch mode)
npm run dev

# Build for production
npm run build

# Lint
npm run lint
```

## Credits

This plugin uses the [MusicBrainz API](https://musicbrainz.org/doc/MusicBrainz_API). MusicBrainz is an open music encyclopedia that collects and makes available music metadata.

## License

BSD
