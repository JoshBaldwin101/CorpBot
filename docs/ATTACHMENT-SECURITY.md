# Attachment and image security

CorpBot runs on a Raspberry Pi 5 with 4 GB RAM. User-controlled images enter through Discord attachments, Dashboard cargo photos, corporation logos, and cargo finding files. Processing trusts file bytes, not filenames, extensions, or declared MIME types.

## Limits

| Path | Source size | Decoded pixels | Stored result | Notes |
| --- | --- | --- | --- | --- |
| Discord logo download | 25 MB | 64 MP | ≤ 2 MB, ≤ 2048 px on the long side, ≥ 64 px each side | Bytes are read even when Discord's size is wrong. |
| Dashboard logo | 25 MB decoded from the profile payload | 64 MP | Same as Discord logos | Profile JSON is capped at 36 MB to fit a 25 MB file after base64. |
| Discord cargo photo | 25 MB | 40 MP | ≤ 4 MB | Discord CDN only. Incomplete downloads are rejected. |
| Dashboard cargo photo | Browser may send up to 25 MB, then resizes; the BFF and Pi accept 4.1 MB | 40 MP | ≤ 4 MB | Netlify request limits make a 25 MB Dashboard POST unreliable, so the browser compresses first. |
| Finding attachments | Same as Dashboard cargo photos | 40 MP | ≤ 4 MB | Reviewer-only files use the same decoder. |

Animated GIF, TIFF, and WebP keep the first page. Other multipage files are refused. HEIC/HEIF smartphone photos are accepted when the decoder can read them.

## Why these numbers

- 25 MB covers ordinary phone photos and Discord's usual attachment sizes without letting a single upload dominate memory.
- 40 MP cargo / 64 MP logo caps stop decompression bombs before Sharp or `heic-decode` allocate a full raster. Header dimensions are checked first when the format exposes them.
- 4 MB stored cargo photos keep screenshot text readable after a bounded resize and JPEG/PNG/WebP encode.
- One image decode at a time, three cargo uploads waiting, and serialized logo validation keep concurrent Sharp work inside the Pi's RAM.
- The 2 GB free-disk floor (500 MB for loss reports) refuses new evidence before the disk fills.

## Existing protections that remain

- Discord downloads allow only `https://cdn.discordapp.com` and `https://media.discordapp.net`, follow redirects only onto those hosts, and abort after 20 seconds.
- The download reader stops as soon as the byte cap is crossed, even if `Content-Length` is missing or too small.
- Magic-byte checks reject SVG, PDF, archives, and executables.
- Logo encoding already stripped EXIF/XMP/IPTC and re-encoded when needed.
- Cargo uploads already authorized first, used atomic writes, deleted partial files, and swept `.tmp` and orphan evidence files.
- Calculator approval still fully decodes the stored image.

## What this round changed

- Cargo photos are decoded with a pixel cap, first-page limits, and metadata stripping instead of storing the original bytes.
- HEIC dimensions are read from ISOBMFF `ispe` boxes, then confirmed with a decoder probe that does not allocate the raster. Files whose dimensions cannot be established are rejected before `heic-decode` paints pixels.
- Dashboard cargo uploads refuse files over 25 MB or 40 MP before canvas work, and they no longer send an oversized original after a failed resize.
- Discord cargo downloads use the cargo 25 MB limit and cargo error text, not the logo copy.
- Extraction re-encodes with the same 40 MP cap.
- Logo validation runs one image at a time.
- A download whose received length does not match a positive `Content-Length` is treated as incomplete.

## Remaining risks

- Netlify still caps Dashboard cargo bodies at 4.1 MB. A HEIC that the browser cannot decode must be uploaded through Discord or saved as JPEG/PNG first.
- Sharp, libheif and libvips remain native code. Limits reduce exposure; they are not a sandbox.
- Client `accept` lists and Discord filenames are hints only. Server byte checks are authoritative.
- This document does not change retention, OpenAI reading, or who may view evidence.
