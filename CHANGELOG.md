# GPT Sync changelog

## v1.5.5 — Selected Archive Folder Enforcement

- All conversation documents, assets, repair downloads, project files, and archive metadata are now written through the selected File System Access directory handle.
- Removed sync-time fallback to Chrome Downloads/GPT Sync.
- Archive selection now requests read/write permission and sync stops when that permission is unavailable.
- Existing-file checks now inspect the selected archive folder instead of Chrome download history.
- Deliberate diagnostic/report exports continue to use Chrome Downloads.

## v1.5.4 — Release-candidate polish

- Remembers collapsed and expanded dashboard sections across browser restarts.
- Adds a persistent last-sync timestamp.
- Adds a compact archive health badge in the header.
- Adds prerequisite tooltips to disabled workflow buttons.
- Adds Reset UI layout under Advanced tools.

## v1.5.4 — Collapsible Main Sections

- Added collapsible headers to all main dashboard sections.
- Kept the primary workflow sections expanded by default.
- Kept Archive queue collapsed by default to reduce visual clutter.
- Ensured Open local library expands the library section automatically.
- Updated the UI and manifest version to v1.5.4.

# GPT Sync Changelog

## v1.5.2 — Status Placement and Version Display

- Moved Archive health, summary cards, and the Status panel directly below Archive controls.
- Kept Advanced tools below the primary workflow and collapsed by default.
- Updated the dashboard version badge and extension manifest to v1.5.2.


## v1.5.1 — Automatic Local Library Refresh

- Automatically rebuilds the local library index after each completed sync.
- Refreshes after both clean completion and completion with per-file errors.
- Preserves the current library controls and page position instead of opening or scrolling the library.
- Adds a final `Local library refreshed` sync status.
- Avoids duplicate refreshes when the same completion event is delivered more than once.

## v1.5.0 — UI Cleanup and Stable Core

- Rebuilt the dashboard around the normal archive workflow.
- Added a compact archive-health area and clearer primary controls.
- Moved audits, resolver tools, recovery exports and diagnostics into collapsed Advanced tools.
- Grouped technical logs and reports into a collapsed Technical reports section.
- Preserved all existing archive, project-file, recovery, collision and gallery functionality.
- Improved responsive layout for smaller screens.

# GPT Sync v1.4.11

## Gallery availability filter

- Image galleries now display only files that exist locally and pass image-signature validation.
- Unavailable, missing, and invalid `.bin` image references are omitted instead of rendered as empty placeholder cards.
- Gallery headers report how many images are available locally and how many unavailable references were omitted.
- Unavailable records remain preserved in diagnostics, recovery exports, and complete archive audits.

## 1.4.10 — Attachment filename collision fix

- Detects different file IDs that resolve to the same filename inside a conversation.
- Preserves the first filename unchanged and appends the later file's ID before the extension.
- Prevents attachment and image downloads from overwriting a different asset with the same name.
- Applies collision-safe paths both during conversation extraction and again before archive download, so older bundle metadata is repaired too.
- Records collision metadata in `assets.json` for auditability.

## 1.4.9 — Conversation repair resolver fix

- Fixed conversation asset repair incorrectly calling the Project-file request builder with an undefined `projectId`.
- Conversation assets now use the captured native ChatGPT conversation request template with `conversation_id` and `fileId`.
- Project files continue to use their separate project request template and `gizmo_id` resolver path.
- Preserved the manual recovery report from v1.4.8.

- Adds “Show files needing attention” and “Export manual recovery list”.
- Recovers the best available original filename from nested attachment metadata.
- Includes conversation URL, message ID/time, file ID, fallback name, MIME type, size, state, and repair outcome.
- Exports both JSON and CSV manual-recovery reports.
- Keeps signed URLs and sensitive request data out of recovery reports.

## 1.4.7 — Unified Complete Archive Audit

- Adds a complete archive audit covering conversation assets and direct project files.
- Verifies project files against the selected local folder and expected byte size.
- Classifies every discovered file as verified, inaccessible source, source missing, failed, or not yet archived.
- Adds exportable complete-audit JSON and a single pass/fail completeness result.
- Retains working gizmo_id project-file downloads from v1.4.6.

# Changelog

## 1.4.6 — Working Project File Downloads

- Uses the confirmed project-file resolver context: `gizmo_id=<projectId>`.
- Replays the matching native project request when resolving project-level files.
- Follows the signed project download URL and saves files under the project archive folder.
- Records resolver context and response shape without exporting signed URLs.
- Compares Chrome's completed download byte count with the project inventory size and marks mismatches as failed.

## 1.4.5 — Project Resolver Worker Fix

- Captures the matching native direct project request as the resolver replay template.
- Project resolver probes no longer depend on a conversation-list request.
- Waits for the project template through the existing worker readiness retry path.
- Resolver variants are recorded only after a real HTTP request occurs.
- Exposes captured project-template IDs in diagnostics without exporting private headers.

## v1.4.4
- Added **Probe project file resolver**.
- Tests no-context, `project_id`, `gizmo_id`, project-as-`conversation_id`, and combined project/gizmo resolver variants.
- Added a privacy-safe resolver probe export with statuses, response shapes, and signed-URL success indicators.
- Does not export signed URLs or private request headers.

## 1.4.3
- Added project-only file downloading from the verified direct project inventory.
- Added per-project folders with `project.json`, `files.json`, and a `Files` directory.
- Added project archive status and report export.
- Added explicit downloaded, reused, inaccessible-source, source-missing, and failed classifications.
- Added a project-file resolver that does not require a conversation ID.

# Changelog

## 1.4.1
- Fixed the **Probe project files** button remaining disabled after successful conversation discovery.
- Restored the button correctly when a saved discovery result is loaded after reopening the dashboard.
- No archive folder selection is required for the project inventory probe.


## v1.4.0 — Project Inventory Foundation

- Added **Probe project files** after conversation discovery.
- Detects unique ChatGPT Project IDs from discovered conversations.
- Opens each project in a temporary isolated worker tab and captures native project/file request shapes.
- Extracts and de-duplicates visible `file_*` records.
- Adds a redacted project inventory JSON export.
- Adds project/workspace identifiers to newly archived conversation metadata.
- Keeps v1.3.3 fresh-folder sync and v1.3.2 summary accuracy behaviour.
- Project-only file downloading is deliberately deferred until this probe confirms the current endpoint shape.


## 1.3.3

- Fixed first-run sync into a brand-new empty archive folder.
- `Sync archive` now accepts zero local `metadata.json` files as a valid fresh archive.
- Clears stale extension-side sync catalog state before starting a fresh archive, so every discovered conversation is treated as new.
- Local audit buttons still warn when an empty folder is selected; only the archive start path permits and initialises an empty folder.
- Retains v1.3.2 mutually exclusive asset summaries and `inaccessibleSource` reporting.

## 1.3.2

- Fixed inaccessible-source records being counted as reused and complete.
- Added a separate `inaccessibleSource` summary field.
- Made complete, inaccessible, missing, failed, skipped and pending totals mutually exclusive.
- Preserved inaccessible and confirmed-missing decisions without re-resolving them.
- Updated dashboard progress text and version labels.

## 1.3.1
- Restored visible batch archive and queue-report controls.
- Added a second Export batch report button to the top control area.
- Loads the last saved batch state so stopped/completed reports remain exportable after reopening GPT Sync.
- Corrected diagnostic report version text.
- Retains v1.3.0 asset-specific source handling and the v1.2.6 discovery baseline.

# Changelog

## v1.3.0 — Asset-Specific Source Handling

- Built on the proven v1.2.6 discovery bridge.
- Treats HTTP 403 asset responses as `inaccessible_source`, not authentication failure.
- Stops retrying and rebuilding workers for asset-specific 403 responses.
- Records asset source context, including library-file IDs and content type.
- Preserves inaccessible-source decisions on later incremental runs.
- Keeps 404/410 as the only confirmed-missing states.


## 1.3.0
- Restored the proven v1.2.6 native request capture and discovery path unchanged.
- Added comparative file probes for selected assets and known-good controls.
- Captures HTTP status, content type, selected response headers, final URL, response shape, and a redacted response preview.
- Classifies HTTP 403 as `forbidden_unknown` for diagnosis rather than assuming authentication failure.

# GPT Sync Changelog

## 1.3.0 — Comparative File Diagnostic

- Compares selected failing assets with two previously successful control assets in the same worker session.
- Captures HTTP status, content type, selected response headers, final URL, response shape, and a redacted response preview.
- Classifies HTTP 403 as `forbidden_unknown` until the response evidence identifies the cause.
- Records worker page and native request-template diagnostics.
- Produces a clear comparison result: asset/context-specific, file-endpoint replay/authentication, mixed availability, or inconclusive.

# GPT Sync changelog

## 1.2.7 — Endpoint-Specific Request Replay

- Rebuilds `x-openai-target-path` and `x-openai-target-route` for each replayed backend endpoint instead of carrying `/backend-api/conversations` values into file resolver requests.
- Preserves the captured authenticated native request context while removing invalid transport-only headers.
- Adds clearer resolver response previews for rejected file probes.
- Full diagnostic now stops immediately on the first file-endpoint authentication failure and records the exact failed probe.

## 1.2.7 — Multi-Asset Diagnostic Selection
- Added a conversation selector for full diagnostics.
- Prefers known asset-heavy conversations such as Create Rings in AE or GPT sync.
- Reports asset references found and selected before testing.
- Marks runs with fewer than 10 tested assets as incomplete.
- Automatically exports both the redacted JSON timeline and REPORT.txt after every run.
- Preserves staged 2/5/10 second pacing and rate-limit detection.

## 1.2.5 — Full Diagnostic Mode
- Added a controlled 15-asset diagnostic run with staged 2/5/10 second pacing.
- Captures worker lifecycle, request timing, timeout values, HTTP status, response shape, failure classification, request counts, and rate-limit evidence.
- Stops the controlled test on detected rate limiting.
- Exports a redacted full diagnostic JSON and human-readable REPORT.txt.

# Changelog

## v1.2.4

- Automatically refreshes the local archive library after folder selection and verification.
- Automatically restores the library index when a remembered folder already has read permission.
- Records rate-limit cooldown start, automatic resume, and manual resume events.
- Includes cooldown history in queue reports and the queue log.

## v1.2.3
- Added a 2.5-second minimum gap between asset resolver requests.
- Added automatic 5, 10, then 20-minute cooldowns for rate limiting.
- Pauses and resumes the same asset rather than marking it unavailable.
- Treats repeated worker 403 failures as a likely rate-limit condition.
- Added dashboard cooldown status and Resume now control.
- Records rate-limit state in queue reports.
- Preserves confirmed-missing status only for 404/410 responses.
