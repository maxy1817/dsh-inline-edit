# Changelog

## 0.6.1

- Show the current file, its position and byte progress in both edit modes. Keep the uploading state visible across message remounts and wait for the host receipt before reporting acceptance.
- Identify the affected file and explain upload failures without showing raw paths, receipts or server responses. Keep unsent edits and existing branch recovery available.
- Distinguish reading images, reusing branch attachments and sending media. Use an indeterminate bar when the host cannot report bytes.

## 0.6.0

- Regenerate directly from a sent message using the native refresh action next to Edit. Keep original text, images and files in order and respect the configured destination.
- Preserve parked drafts on branch retries and block in-place retries that would discard a draft. Share the pending-request guard with inline editing.
- Stop a fork before creation if its history would replay queued input.
- Update the development and test dependencies to DSH 0.4.0-rc.2 and retain support for rc.1.

## 0.5.0

- Support DSH 0.4.0-rc.1 with Cordis 4.3 and Schemastery 3.21. The desktop and marketplace can load the plugin again on this host.
- Run the existing edit, attachment, settings and session recovery tests against the new DSH packages.

## 0.4.0

- Support DSH 0.3.0-rc.2, Cordis 4.2 and React 19.
- Identify edits by the original message ID and require up-to-date projections before regenerating in the current conversation.
- Use the new host chat and settings interfaces while retaining branch editing and attachment handling.

## 0.3.2

- Reuse original images when editing in a new branch on DSH 0.2.2, preserving their position among text and files.
- Keep attachments with the selected text when cutting and pasting within the same open editor.
- Make the first attachment insertion in a text-only draft undoable and restore it at the original position on redo.
- Keep a current edit locked across message-row remounts while its request is pending. Clear the draft only on explicit acceptance for the same session; keep an ambiguous outcome locked for inspection.
- Check image support against the session’s selected model, using agent options only on older DSH versions without the selection API.
- Verify the source session and linked skill or session-reference context on the Host before planning a branch or reusing its files.
- Read streamed JSON into a bounded byte buffer instead of retaining transport chunks; reject oversized bodies before dispatch.

## 0.3.1

- Accept the current DSH staged upload receipt when adding an ordinary file during regeneration in the current conversation. Continue accepting the legacy file reference.
- When keeping ordinary files in an edited branch, use the child returned by the Host's fork of the selected message boundary. Refresh the client session list before opening the branch.
- Preserve the order of text and attachments in the editor, in both submit modes, and in chat history.
- Keep unsent edits in window memory, keyed by session and message. Reopen the same message to restore its text and attachments after switching chats.
- Offer “Edit in a new branch” directly on older main messages when the current conversation mode is selected. Sending creates the branch.

## 0.3.0 — historical release entry revision (2026-11-07)

- Correct the manifest at the historical v0.3.0 tag together with its same-name release archive, so marketplace catalogs still pinned to the old URL receive consistent compatibility metadata. Keep package version 0.3.0 and production code unchanged.
- Preserve the original commit as v0.3.0-original and the original archive as dsh-inline-edit-0.3.0-original.tgz. Keep v0.3.0-compat.1 and its separate compatibility archive available. Verify the canonical raw manifest, both release archives and all 16 production JavaScript/image files; exact commits and SHA-256 digests are recorded in docs/VALIDATION.md. Re-run all 339 repository tests successfully.
- Document that the live website catalog and the npm/CDN catalog publish separately. A changed archive URL gets a separate compatibility cache key; an existing URL can retain old manifest facts for 24 hours. Remote publication does not update an installed plugin or clear a user's cache.

## 0.3.0 — compatibility revision (2026-11-06)

- Keep package version 0.3.0. Initially publish corrected metadata under the separate maintenance tag v0.3.0-compat.1 so updated marketplace entries read the corrected manifest; subsequent historical-entry revision and original-release preservation are recorded separately above.
- Declare explicit 0.2.1 and 0.2.2 prerelease branches in both engines.dsh and the dsh-llm peer, and accept the verified schemastery 3.19.x line alongside 3.18.x. Retain the pinned development baseline and production code.
- Add five release compatibility regressions covering supported hosts, excluded boundaries and lockfile consistency; 339 repository tests pass. Verify 114 Host-related tests against the installed DSH 0.2.2-rc.1 runtime and import the prebuilt plugin using its actual peer packages without calling external models.

## 0.3.0

- Place retained and newly added ordinary files in the same Lexical text flow as native blue atomic labels, without an added delete X. Keep images in their preview row.
- Preserve the caret across file picking and continue typing immediately after inserted files, without adding spaces. Support text before, between and after file labels.
- Delete whole attachment tokens with Backspace, Delete or Cut, and restore the original attachment reference or File with Undo. Keep attachment payloads separate from the exact body text.
- Extend the declared DSH compatibility range to `>=0.2.1-rc.3 <0.2.3-0`. Desktop testing was confirmed before release; automated Web/Host checks remain pinned to rc.5.
- Pass 334 automated regressions covering the real editor's selection, clipboard, history, keyboard and composition events. Verify the official DSH 0.2.1-rc.5 Web/Host with an isolated offline provider, including recovery after a real Host restart, and browser file removal, Undo, multi-file insertion, continued typing and branch submission. See docs/VALIDATION.md for the exact scope.

## 0.2.14

- Display retained and newly added ordinary files as compact native blue reference labels, retaining their attachment objects and separate remove actions.
- Keep file mentions recognized by DSH as blue atomic labels when opening the message editor. Preserve the exact underlying text, file paths, quotes and line breaks for submission and clipboard operations.
- Use an isolated Lexical editor and an adapted native reference node for messages containing file mentions; retain the plain textarea for other messages. Keep image preview and upward expansion behavior.
- Update source, prebuilt output and documentation. Final regression and browser verification were not run at the user's request.

## 0.2.13

- Open retained and newly added image thumbnails in DSH's native ImageLightbox, preserving its backdrop, Escape, focus trapping and close behavior without discarding the edit draft.
- Anchor the message's bottom edge while opening, resizing or cancelling the editor and changing attachments, so available conversation scrolling makes the editor expand upward. Respect nested scroll boundaries and user scroll input.

## 0.2.12

- Send edited messages with Enter in both modes; use Shift+Enter for a newline and retain Ctrl/Cmd+Enter as send shortcuts.
- Preserve IME confirmation, empty-input and submission guards. Ignore held-key repeats so an unsuccessful send is not automatically repeated.

## 0.2.11

- Observe the native settings describe mirror alongside the cached form, distinguishing failed reads, unavailable services and invalid mode values from session readiness.
- Retry a failed initial settings read when reopening Settings, with an explicit Retry action after failure. Pending retries are deduplicated and failures do not start a polling loop.
- Require an explicitly accepted branch/current value before enabling editing, preserving the saved mode and existing busy-session guards.

## 0.2.10

- Hide Copy when a message has no non-whitespace text, keeping its clock, edit eligibility and regeneration behavior. Preserve all text whitespace when copying messages that also contain attachments.
- Show thumbnails for retained images through the host's image loader and for newly added images through local object URLs. Keep filenames and removal available when previews fail.
- Ignore late preview results after removal, cancellation or source changes. Release only object URLs created by the editor, preserving the host's cached image URLs.

## 0.2.9

- Shorten Copy, Edit, Attach files and latest-message restriction hints in Chinese and English, preserving full accessible action labels and submission warnings.
- Release focus on pointer copy without moving keyboard focus or stealing focus when clipboard promises settle. Keep success and failure feedback.
- Show the full local date and time, including year and seconds, on clock hover or keyboard focus. Keep the compact clock and its midnight refresh; pointer activation of the clock does not hold the toolbar open.

## 0.2.8

- Center short hints 8px below their own button, matching native DSH placement. Keep long edit restrictions aligned with the button's right edge; clamp near viewport edges before flipping, and remove the distant left-of-row and diagonal placements.
- Match the native local message clock: time today, month/day on other dates, and year across years. Refresh at local midnight and keep invalid timestamps from breaking message actions.
- Scope control avoidance to the current message so unrelated turn controls do not displace hints. Retain native tooltip interaction, scrolling updates and previous resend/cancel fixes.

## 0.2.7

- Allow unchanged text-only messages and text with attachments to regenerate in both modes using Send or Ctrl/Cmd + Enter. Remove the client and Host content-change requirement while retaining empty-input and submission checks.
- Give each confirmed regeneration a fresh request ID so another explicit send is not mistaken for an earlier request when the message component is reused.
- Stop pointer cancellation from refocusing Edit and leaving the message action bar visible after the pointer moves away. Keyboard cancellation and Escape still restore focus.
- Cover unchanged text and attachments through UI, coordinator, Host context replacement and strict disk recovery. This is a local patch build, not a remote publication.

## 0.2.6

- Allow unchanged attachment-only messages to be explicitly resent from the editor in both branch and current-conversation modes, including after a failed model run. No dummy text or attachment replacement is required.
- Keep unchanged text-bearing messages blocked and retain busy-session, duplicate-request, uncertain-outcome, attachment authorization and size/model checks.
- Add UI, coordinator and direct Host regressions. This is a local patch build, not a remote publication.

## 0.2.5

- Place message edit/copy hints to the left, clearing timestamps and neighboring controls on the same row before using fallback positions.
- Keep the information hint 6px below and to the right of its icon.
- Add two placement regressions; 126 automated tests pass.
- Synchronize installation, publishing and validation documentation with 0.2.5. Keep both public READMEs text-only, without screenshot embeds or preview links.
- Pin src/style.css checkout line endings in .gitattributes so Git normalization does not change the CSS string embedded in the existing bundle. This release-preparation step does not alter source or compiled JavaScript.

## 0.2.4

- Prefer top/end placement for message edit/copy tooltips to avoid the turn toolbar below. Fall back when the viewport leaves no space above.
- Preserve existing edit eligibility and hidden-button rules. Add two placement regression tests (124 tests total).

## 0.2.3

- Show bordered mode choices with theme-aware selection; scope layout to the plugin.
- Remove duplicate inline notices after unavailable edit clicks; retain hover/focus explanations and submission errors.
- Unify action tooltips and portal typography. Crowded placements remain visible at the least-obstructed corner; measure immediately instead of waiting for ResizeObserver.
- Align documentation, screenshot formats and source/build version checks.

## 0.2.2

- Adapt DSH's published MIT Tooltip for the mode indicator and unavailable edit action. Show only the mode name; keep detailed rules in Settings. Prefer the lower-right corner, avoid controls, track scroll, and retain native styling and interactions.
- Drop superseded recovery payloads from the active message surface on repeated edits, including accumulated revision chains from earlier releases.
- Fork edited replacements from their original boundary, excluding obsolete recovery metadata and queued admissions.
- Do not replay an interrupted edit on resume or retry after newer user input has arrived.
- Add context regression coverage for cache invalidation, later followups, tools, supplements, removed attachments, repeated revisions, forks and strict disk replay. Test the actual native Tooltip component.

## 0.2.1

### Editor hints

- Name the active draft's regeneration mode in the information-icon and Send tooltips, following the mode pinned when editing begins.
- Dismiss edit-eligibility notices after 3.5 seconds and immediately when eligibility changes; keep the reason on the edit button's tooltip.
- Keep submission failures and uncertain outcomes visible for recovery.

### Security hardening

- Enforce host image batch limits across retained and new images; validate the proposal before storage and admit new images as one batch.
- Reject associated skill/session references on the Host, using durable context events.
- Pin regeneration mode when opening a draft; settings changes apply to subsequent drafts.
- Persist uncertain current-edit request identifiers in tab session storage (memory fallback); cancel/remount does not unlock them. Explicit outcome confirmation is required to unlock.
- Render unsupported attachment structures without crashing the editor initialization.
- Storage/normalization failures can still leave unreachable attachment objects; no unsafe file deletion is attempted.

## 0.2.0

- Native Settings → Message editing, with persistent branch/current-conversation modes.
- Current mode retains the Session ID and regenerates from the latest idle-submitted main message.
- Generation-time steering and queued supplemental messages remain ineligible after replay/restart; both UI and Host enforce this.
- Text-only and attachment-only current edits use native upload receipts and trusted original references.
- Durable, producer-owned surface replacement with idempotent requests, idle maintenance locking and recovery.
- Public slot bridge preserves native message rendering while filtering superseded chat content.
- Settings explain scope, later-content replacement, audit history and tool effects; light/dark/narrow layouts verified.
- Released V4 disk-codec regression tests plus real DSH stop/start validation.

## 0.1.0

- Native inline user/steering editing with Cancel and Send.
- Independent text/attachment changes; file picking, dropping and pasting.
- Preserved source conversations and authenticated, immutable file reuse.
- Clean first-message fork boundary; no extra empty turn preambles.
- DSH theme tokens, IME, keyboard, duplicate-send prevention and recovery.
- Native DSH SVG artwork with attribution; light/dark themes and narrow-window validation.
- Compatibility target: DSH 0.2.1-rc.3.
