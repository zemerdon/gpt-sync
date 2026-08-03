# GPT Sync

**A private, local archive for your ChatGPT conversations, images, attachments, and Project files.**

GPT Sync is a Google Chrome extension that discovers your ChatGPT history and saves an incremental archive to a folder you choose on your computer. It includes a local library for browsing archived conversations and assets, archive verification, project-file support, recovery diagnostics, and clear reporting when ChatGPT no longer provides a file.

> **Current version:** v1.5.4  
> **Supported browser:** Google Chrome on desktop

## What GPT Sync does

- Archives ChatGPT conversations to a local folder.
- Downloads images and attachments that are still available from ChatGPT.
- Archives files stored directly in ChatGPT Projects.
- Skips files that are already archived and verified.
- Refreshes the local library automatically after each sync.
- Provides a local conversation, image, and attachment browser.
- Prevents duplicate filenames from overwriting different files.
- Filters unavailable or invalid images out of the visual gallery.
- Verifies local files against discovered archive records.
- Separates unavailable source files from genuine extension failures.
- Exports detailed audit and manual-recovery reports.

## Privacy

GPT Sync is designed as a local-first tool.

- Your archive is written to a folder you select.
- Conversation and file processing takes place in your browser.
- GPT Sync does not require a separate cloud service or account.
- GPT Sync does not upload your archive to an external server.

As with any browser extension that reads private account data, review the source before installing it and only install builds from a source you trust.

## Requirements

- Google Chrome on Windows, macOS, or Linux.
- An active signed-in session at `https://chatgpt.com`.
- Permission to read and write the selected local archive folder.
- Enough free disk space for your conversation assets.

GPT Sync is developed and tested for **Google Chrome on desktop**. Other Chromium-based browsers may work, but they are not officially supported.

## Installation

GPT Sync is currently installed as an unpacked Chrome extension.

1. Download the latest GPT Sync release ZIP.
2. Extract the ZIP to a permanent folder.
3. Open Chrome and visit:

   ```text
   chrome://extensions
   ```

4. Enable **Developer mode**.
5. Select **Load unpacked**.
6. Choose the extracted GPT Sync folder containing `manifest.json`.
7. Pin GPT Sync from Chrome's Extensions menu for convenient access.

Do not load the ZIP itself. Chrome must be pointed at the extracted folder.

## Getting started

1. Open GPT Sync.
2. Select or create your local archive folder.
3. Run **Discover conversations**.
4. Run **Sync archive**.
5. Run **Verify local archive**.
6. Open the local library to browse conversations and available assets.

After a completed sync, GPT Sync automatically refreshes the local library while preserving the current search, filters, selected view, and page position.

## Local archive structure

GPT Sync keeps conversation and Project content separate and uses stable IDs in folder names to avoid ambiguity.

```text
GPT Sync/
├── Conversations/
│   └── Conversation title (conversation-id)/
│       ├── conversation.json
│       ├── assets.json
│       └── assets/
│           ├── Images/
│           └── Attachments/
├── Projects/
│   └── Project name (project-id)/
│       └── Files/
└── Diagnostics/
```

The exact contents may evolve between releases, but existing archives are intended to remain incrementally reusable.

## Archive health states

GPT Sync distinguishes local archive problems from files that ChatGPT itself no longer exposes.

| State | Meaning |
|---|---|
| **Verified** | The file exists locally and passed verification. |
| **Inaccessible source** | ChatGPT still exposes a reference, but refuses the file download. |
| **Source missing** | ChatGPT no longer provides the source file. |
| **Failed** | GPT Sync encountered a local or processing error that may need attention. |
| **Not yet archived** | The file has been discovered but has not been successfully archived or classified. |

Unavailable files remain listed in diagnostics and audit reports, but they are not shown as broken items in the visual image gallery.

## Advanced tools

The normal workflow is kept simple. Additional tools are available in the collapsed **Advanced tools** and **Technical reports** sections:

- Project-file inventory and archive tools.
- Complete archive audit.
- Manual recovery list export in JSON and CSV.
- Resolver diagnostics.
- Raw archive and request reports.
- Reset UI layout.

These tools are mainly intended for troubleshooting, validation, and release testing.

## Important limitations

GPT Sync can only archive content that your current ChatGPT session is allowed to retrieve.

A conversation may still contain a filename and file ID even when the underlying binary has been deleted, expired, or made inaccessible by ChatGPT. In those cases, GPT Sync records the source condition but cannot reconstruct the missing content.

Testing against the official OpenAI data export showed that some blocked files may appear only as metadata and may not be included as downloadable binaries. GPT Sync therefore cannot guarantee recovery of every historical attachment.

GPT Sync also depends on ChatGPT's current private web application endpoints. A future ChatGPT interface or backend change may require an extension update.

## Updating

1. Download and extract the new release.
2. Open `chrome://extensions`.
3. Remove the older unpacked build or update its folder contents.
4. Load the new extracted folder.
5. Re-select the existing archive folder when prompted.

Your archive is stored separately from the extension and should not need to be deleted during an update.

## Troubleshooting

### GPT Sync cannot discover conversations

- Confirm that you are signed in at `chatgpt.com`.
- Refresh the ChatGPT tab.
- Reload GPT Sync from `chrome://extensions`.
- Run discovery again.

### The archive folder is unavailable

Chrome may require folder permission again after a browser restart or extension reload. Select the same archive folder and approve access.

### A file is marked inaccessible or missing

Open the related conversation and try the file manually. When ChatGPT itself shows **Forbidden**, **Unavailable**, or no download option, GPT Sync cannot recover that binary through the current account session.

### The local gallery omits an image

The gallery only shows files that exist locally and pass image-signature validation. Omitted records remain visible in diagnostics and audits.

## Release status

v1.5.4 is the current release-candidate baseline. The core archive engine is considered functionally complete for its supported Chrome desktop scope, with the focus now on regression testing and release polish.

## Security and responsibility

GPT Sync accesses private ChatGPT account content through your signed-in browser session. Use it only on a computer and Chrome profile you trust. Protect the selected archive folder because it may contain private conversations and uploaded files.

## Disclaimer

GPT Sync is an independent community project. It is not affiliated with, endorsed by, or supported by OpenAI.

ChatGPT and OpenAI are trademarks of their respective owners.
