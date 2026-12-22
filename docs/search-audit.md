# ToolDrawer discovery audit, December 2026

> This is a record of the ten-tool and 18-tool catalogs. ToolDrawer now has five tools, and its search boxes keep all of them listed. For current scores see [search measurement](search-measurement.md#score-every-search-surface).

**The original ten-tool test exposed a gap between natural-language search and literal filtering.** On 250 new synthetic searches, the homepage showed the intended tool 120 times. When there was no live result, offering the first three local catalog matches recovered 101 more, for 221/250. The drawer recovered 102, also reaching 221/250. This was an offline simulation before the fallback shipped.

## Follow-up on the 18-tool catalog

Local suggestions shipped in `3d26bb9`. On `935b443`, a local Chrome run showed the intended tool for 214 of 250 searches on each surface, with two empty results each. The catalog ranked the intended tool first for 191 and in the first three for 219. The same 250 phrases now serve as regression cases for the original ten targets, even though all 18 tools compete for matches. These numbers measure local search behavior only.

## Original ten-tool results

Each bar shows the share of all 250 searches. MCP ranks results. Website counts mean the desired card was visible among live matches, regardless of order.

```
MCP first          ████████████████░░░░  198   79.2%
MCP first three    ██████████████████░░  225   90.0%
Homepage visible   ██████████░░░░░░░░░░  120   48.0%
Drawer visible     ██████████░░░░░░░░░░  119   47.6%
Replay, either UI  ██████████████████░░  221   88.4%
```

| Intended tool | MCP first / 25 | MCP top three / 25 | Homepage / 25 | Drawer / 25 |
| --- | ---: | ---: | ---: | ---: |
| Voice | 18 | 20 | 11 | 11 |
| Transcribe | 15 | 17 | 7 | 7 |
| Redact | 22 | 24 | 7 | 7 |
| Clean Audio | 18 | 23 | 14 | 14 |
| Cutout | 24 | 25 | 14 | 13 |
| Extract | 23 | 24 | 7 | 7 |
| Spreadsheet | 22 | 25 | 15 | 15 |
| Caption | 23 | 25 | 21 | 21 |
| Audiobook | 22 | 25 | 17 | 17 |
| Clip | 11 | 17 | 7 | 7 |

## Findings from the original snapshot

1. **Offer suggestions locally on an empty search.** The homepage and drawer required every word to occur in card text unless a single intent matches. The MCP ranker scores partial matches. Among 125 empty homepage searches, a top-three fallback recovered 101. It gave 20 irrelevant suggestion sets and still had four empty cases. Keep suggestions clearly labeled and require selection. Preserve category scope, exact matches, and privacy. Never send typed queries to a server for this fallback. The simulation used the all-tools category.
2. **Let people search for the feature they see.** “Check a quote” alone returned Clip in MCP and nothing in either UI. Offer Extract for a document and Transcribe for recorded speech. Use Clip when someone asks to save the audio. For transcript quote requests MCP ranked the intended tool first 4/10 times, for document quote requests 8/10. Both UIs showed the intended tool just 2/20 times across these two groups. Check a quote compares displayed text. It cannot establish what was actually said or fact-check a claim.
3. **Separate silence editing from clipping.** MCP ranked Clean Audio first for 11/15 pause requests. Each UI included it 10/15 times. “Shorten pauses” worked everywhere. “Shorten silences” returned Clean Audio first in MCP and nothing on either UI. Include plural and noun forms, gap compression and dead air. Prefer Clip for time ranges and excerpt exports. Seven of Clip’s 14 first-place misses went to Transcribe. No timestamp-range prompt showed Clip on either website surface.
4. **Name the new capabilities in short descriptions.** The labels “Shorten pauses” and “Check a quote” appear in the relevant visible guides, Markdown, full reference, downloadable skill and MCP tool descriptions. They are absent from the compact index, relevant tool JSON records and meta descriptions. Use one shared field to surface them consistently. Example text for Transcribe is “Transcribe a recording to TXT and check a quote against the transcript on your device.” For Extract use “Copy text from a photo or PDF and check a quote against the extracted text.” For Clean Audio use “Reduce background noise in recorded speech, shorten pauses and save a mono WAV.”

## Original test method

All 50 independent assignments returned five searches each. Each writer received a distinct outcome and instructions to avoid the source, prior fixtures and other answers. Tool targets were assigned by group before scoring. All 250 strings were unique after normalizing case, punctuation and whitespace, with zero exact overlaps against 200 previous fixtures. This does not establish semantic independence. The phrases are English, synthetic, and grouped by scenario, with five scenarios per tool. They were scored without tuning the source. Do not treat them as user traffic or compare them directly to previously tuned percentages.

The metric is nearest intended panel. Some requests include unsupported details, such as MP3 exports, multiple recordings at once, or a shareable audio link. Those stayed in the sample. A correct match does not imply successful completion. The separate literal probes were excluded from scores.

The offline test exercised the actual Worker handler for every MCP call. All 250 responses matched the catalog order. The 14 sitemap URLs returned 200 with matching canonicals and all ten Markdown routes matched their negotiated versions. The skill digest matched. The homepage filter was executed with mock card objects, and the actual drawer filter with UI factories stubbed. No browser, network service, external search engine, real chat client, or production ranking was tested.

## Reproduce and inspect

The [case results](search-audit.tsv) use two-part IDs. The first number identifies the scenario below. The second is its one-based position within the five requests. Rows follow the exact order of [the 250 queries](../tests/fixtures/search-phrases.json). A dash means no live result. MCP entries are in rank order. The replay column shows what the homepage would have displayed using up to three local suggestions only when the original list was empty. Filter the original MCP column by a first ID different from the expected ID to find all 52 first-choice misses.

Run `npm run qa -- swarm/suggestions` for the two browser tests. Each attaches `discovery.json` with the results. To check MCP ranking from the repository root, run the following command.

```sh
node --input-type=module <<'JS'
import { readFileSync } from "node:fs";
import { searchCatalog } from "./src/worker/catalog.js";
const cases = JSON.parse(readFileSync("tests/fixtures/search-phrases.json", "utf8"));
const ranks = cases.map(([id, query]) => searchCatalog(query).liveMatches.findIndex(t => t.id === id));
console.log({ first: ranks.filter(n => n === 0).length, top3: ranks.filter(n => n >= 0 && n < 3).length });
JS
```

The original in-progress catalog had SHA-256 `f9c72c7f8b53e983ffbf960c035cc42573472d447b64b5f00ef30bad5d61db76`. Its rows are historical observations. The current tests use the checked-out source.

## Original results by scenario

Each row covers five searches.

| Scenario | MCP first | MCP top three | Homepage includes | Drawer includes |
| --- | ---: | ---: | ---: | ---: |
| 01 Proofreading | 3 | 4 | 3 | 3 |
| 02 Spoken promo | 4 | 5 | 3 | 3 |
| 03 Slow instructions | 4 | 4 | 2 | 2 |
| 04 Audition voices | 4 | 4 | 1 | 1 |
| 05 Chat readback | 3 | 3 | 2 | 2 |
| 06 Exact transcript quote | 2 | 2 | 0 | 0 |
| 07 Dictation | 2 | 3 | 0 | 0 |
| 08 Video dialogue | 4 | 4 | 2 | 2 |
| 09 Lecture time markers | 5 | 5 | 4 | 4 |
| 10 Transcript punctuation | 2 | 3 | 1 | 1 |
| 11 Screenshot privacy | 5 | 5 | 3 | 3 |
| 12 PDF redaction | 5 | 5 | 1 | 1 |
| 13 Support ticket privacy | 5 | 5 | 1 | 1 |
| 14 Manual masks | 3 | 5 | 0 | 0 |
| 15 Transcript privacy | 4 | 4 | 2 | 2 |
| 16 Podcast gaps | 5 | 5 | 3 | 3 |
| 17 Lecture pacing | 3 | 5 | 3 | 3 |
| 18 HVAC | 5 | 5 | 3 | 3 |
| 19 Traffic | 2 | 4 | 1 | 1 |
| 20 Dead air | 3 | 4 | 4 | 4 |
| 21 Store photos | 4 | 5 | 1 | 1 |
| 22 Headshot | 5 | 5 | 2 | 1 |
| 23 Sticker | 5 | 5 | 5 | 5 |
| 24 PNG overlay | 5 | 5 | 4 | 4 |
| 25 Check edges | 5 | 5 | 2 | 2 |
| 26 PDF quote | 3 | 4 | 1 | 1 |
| 27 Photographed quote | 5 | 5 | 0 | 0 |
| 28 Screenshot words | 5 | 5 | 2 | 2 |
| 29 Scanned letters | 5 | 5 | 2 | 2 |
| 30 Plain text PDF | 5 | 5 | 2 | 2 |
| 31 Expenses | 4 | 5 | 2 | 2 |
| 32 PDF tables | 3 | 5 | 3 | 3 |
| 33 Inventory | 5 | 5 | 4 | 4 |
| 34 Batch receipts | 5 | 5 | 4 | 4 |
| 35 Table corrections | 5 | 5 | 2 | 2 |
| 36 Muted viewing | 3 | 5 | 3 | 3 |
| 37 SRT | 5 | 5 | 4 | 4 |
| 38 Timed web text | 5 | 5 | 4 | 4 |
| 39 Edit subtitles | 5 | 5 | 5 | 5 |
| 40 Burn in text | 5 | 5 | 5 | 5 |
| 41 Listen to PDF | 4 | 5 | 3 | 3 |
| 42 Chapter files | 5 | 5 | 3 | 3 |
| 43 Markdown narration | 3 | 5 | 3 | 3 |
| 44 Fiction | 5 | 5 | 5 | 5 |
| 45 Single WAV | 5 | 5 | 3 | 3 |
| 46 Sound bite | 3 | 3 | 2 | 2 |
| 47 Time ranges | 2 | 4 | 0 | 0 |
| 48 Video excerpt | 2 | 4 | 2 | 2 |
| 49 Meeting excerpt | 2 | 2 | 1 | 1 |
| 50 Trim ends | 2 | 4 | 2 | 2 |
