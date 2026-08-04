# GPT Sync v1.5.5

## Gallery availability filter

- The image gallery displays only valid images available in the selected local archive.
- Missing, inaccessible, or invalid image references are omitted from the visual grid while remaining available in diagnostics and audit reports.

This build prevents different ChatGPT assets with the same original filename from overwriting one another. Later duplicates are saved with their file ID appended before the extension.

Incremental local archive for ChatGPT conversations and assets.

## Project inventory foundation

This release adds the first native project-file inventory probe. After conversation discovery, **Probe project files** opens each detected ChatGPT Project in an isolated temporary worker tab, observes project/file API responses, and exports a redacted inventory report.

The probe is intentionally diagnostic in v1.4.3: project-only files are not downloaded until the live endpoint and resolver fields are confirmed from the exported report. Existing conversation archiving, local verification, incremental skipping, and inaccessible-source classification are unchanged.


## v1.4.3 probe-button fix
After conversation discovery completes, **Probe project files** is enabled immediately. The probe uses ChatGPT project pages and does not require selecting a local archive folder.


## Project inventory accuracy

v1.4.3 accepts file records only from the direct response for the project currently being probed. Sidebar records are ignored because they are global and cannot be safely attributed to an individual project.


## Project file archive
Run conversation discovery, probe project files, then click **Archive project files**. Project-only files are saved under `GPT Sync/Projects/<name> (<projectId>)/Files`. The project archive report records files that ChatGPT no longer exposes.


## Manual recovery report
After running the complete archive audit, use **Show files needing attention** to display unresolved items and **Export manual recovery list** to save JSON and CSV reports under `GPT Sync/Diagnostics`.



## v1.5.2 — Status Placement and Version Display

- Moves Archive health, request status cards, and the Status panel directly below Archive controls.
- Keeps Advanced tools collapsed below the primary status area.
- Updates the visible dashboard version to v1.5.2.

## v1.5.1 — Automatic Local Library Refresh

- Refreshes the local library automatically whenever a sync completes.
- Applies after clean completion and completion with recoverable per-file errors.
- Preserves the current library search, filter, project selection, tab and page position.
- Does not force-scroll the user to the library during the automatic refresh.
- Reports `Local library refreshed` in the final sync status.

## v1.5.0 dashboard

The normal workflow is now presented first: choose an archive folder, discover conversations, sync, verify, and browse the local library. Audits, diagnostics, resolver probes, and recovery exports remain available under Advanced tools.


## v1.5.5 — Collapsible Main Sections

- Makes Archive controls, Archive status, Archive queue, Local archive library, and Conversation sync collapsible.
- Keeps primary sections open by default while leaving Archive queue collapsed until needed.
- Opening the local library automatically expands its section before scrolling.
- Updates the visible and manifest version to v1.5.5.
