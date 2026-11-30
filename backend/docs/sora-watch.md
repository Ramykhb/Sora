# Sora Watch

Turn on **Sora Watch** in an active capture session. **Detect obstacles** is a separate switch. Open **Preferences → Manage Sora Watch** to see watches and results, edit a presence request, check a target again, or cancel requests. Dashboard Preferences shows the selected session’s switches and the signed-in account’s watch list.

## Examples

| Request | What Sora checks |
| --- | --- |
| “Tell me when you see a laptop” | One clear match for the existing presence watch. |
| “Tell me whenever the door opens” | First establishes a closed baseline. A reliably open view announces once. Seeing it reliably closed rearms the opening condition. |
| “Watch the washing machine and tell me when it finishes or displays an error” | Looks for a visible completion indicator, END, or an error. The first confirmed alternative completes the watch. |
| “Tell me when the indicator is green and when it flashes” | Up to three separately tracked conditions. An explicit “and when” requests independent results. |
| “Read the display every five minutes for the next hour” | Reports legible text after each eligible check, even if the reading is unchanged. |
| “Check the display every five minutes and tell me if it changes” | Records a baseline and reports visibly changed readings. |
| “Tell me if the door is open when I return” | Saves the request and waits for the user to point at the target and say “Check the door again.” |
| “Préviens-moi chaque fois que le voyant devient vert” | Watches for a reliable change to green after a baseline. |
| “يا سورا، خبرني لما الباب بيفتح” | Watches for a visible opening after a closed baseline. |
| “Hé Sora, lis l’écran toutes les cinq minutes” / “افحص الشاشة بعد خمس دقايق” | Schedules a recurring / delayed reading. |

Use “What are you watching?”, “Stop watching the washing machine,” “Stop all watches,” “Keep watching the door for another twenty minutes,” or “Check the washing machine again.” French examples include “Que surveilles-tu ?” and “Arrête de surveiller la porte.” Arabic examples include “شو عم تراقب؟” and “وقف مراقبة الباب”. Exact target names help Sora distinguish similarly named watches.

## Evidence and delivery

The camera must be publishing usable, authorized frames. Dates in results describe when the camera observed the evidence. The time a door moved or an appliance changed while out of view is unknown. Sora pauses a target check after confirmed target loss, an ambiguous match, or a new camera connection. Point at the intended target and explicitly check again. This is a user-confirmed handoff. The feature has no general-purpose physical object re-identification. For a stationary, textured view, local motion comparison uses matched background points and rejects broad image shifts or unreliable alignment.

Presence watches use the existing model and account limits. Complex target-specific conditions and readings share one structured Gemini request per due batch with face-redacted evidence. Whole-frame OCR alone cannot establish which appliance a reading belongs to. Monitoring preserves independent stop-sign OCR and obstacle paths. The watch worker retains no images or message audio. Its only transient comparison buffer is a small grayscale view for motion. Persisted details contain target descriptions, state, and observation timestamps. Watch rows and notices follow account deletion and the watch retention period.

Ordinary notices wait while the microphone is held for recordings, while a message dialogue is active, while the user speaks, and while an answer or SOS is in progress. Obstacle and stop-sign warnings keep their existing priority. An interrupted notice stays pending. Speech completion is acknowledged, with in-app deduplication during retries. After interruption, delivery may restart an unfinished sentence. Different devices or an app restart before the acknowledgment can replay a notice. Muted notices remain available in Preferences. There are no background camera or push notifications.

## Limits and scheduling

- Up to 20 pending watches per account, shared with legacy presence requests. A watch has up to three conditions. The legacy default expiration is still “DETECTION_WATCH_RETENTION_DAYS” (seven days).
- A new condition defaults to 30 minutes. Recurring reports default to one hour. Specify a duration within “WATCH_MAX_DURATION_SECONDS” (four hours by default). A one-time reading must be due before expiry. Recurring checks require at least a one-minute interval.
- The existing stream loop offers work at its current cadence. “WATCH_CHECK_SECONDS” (10 by default) bounds the additional cloud batch rate per backend process. “WATCH_BATCH_SIZE” defaults to three. There is one additional in-flight batch per process and no queue. Unknown or missing conditions are checked less often. With no eligible watch there is no Watch inference.
- The scheduler compares server UTC timestamps and allows a 25-second evidence window after a due time. The retention loop records missed checks and advances directly to the next future slot. The default maintenance cadence is one minute. Late frames cannot satisfy a missed slot. Scheduling supports relative delays and durations. Absolute calendar expressions are outside this phase.
- The current process owns its live camera streams. Database version checks prevent duplicate result commits and reject responses that arrive after cancellation. Cross-process capacity limiting and push delivery are outside this phase.
