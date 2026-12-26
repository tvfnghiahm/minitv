# MiniTV v0.4 — streaming lifecycle audit

Baseline: main commit e401dc0b10e1298919a81c00179925231f041841.
The repository differs from the original prototype ZIP: it has timestamped
MJPEG with an optional PCM companion and a synthetic synchronization demo.
Those features and the legacy endpoints are retained.

## Findings confirmed in the baseline

- The size check used the entire session map, including stopped sessions
  retained for 60 seconds. 100 fast sequential create/delete operations
  produced 51 successful creations and 49 HTTP 429 responses, with no
  FFmpeg process running. This is session capacity exhaustion, not proof
  of OS thread exhaustion.
- DELETE returned before the old FFmpeg had exited, allowing the next
  POST or GET to race with the old process's stream slot. The old code
  also used ChildProcess.killed, which only indicates a signal was sent.
- FFprobe had no independent global concurrency bound, no cancellation
  based on HTTP disconnect, and no cache. Repeated switches could spawn
  multiple probes for the same upstream.
- The browser took a generation token only after awaiting halt(), and did
  not cancel pending session creation. Older responses could outlive
  a newer selection. Removing media did not guarantee immediate
  release of a backend process. Polling could overlap.
- The original browser marked LIVE before any media data was received.
- The PCM companion is a second HTTP response owned by the same FFmpeg
  process. It must be detached and drained when the video stops.

## Implementation

- StreamManager owns active sessions and bounded terminal history separately.
  The live state transitions are probing -> ready -> starting -> streaming
  -> stopping -> stopped; error, expired and ended are terminal.
- ProcessPool is a bounded FIFO for FFmpeg and FFprobe separately. Limits
  include children that are starting or terminating. Leases are released
  only on child close, never on sending SIGTERM or receiving a process error.
- Cancel requests, consume/drain output during termination, escalate to
  SIGKILL after one second, close all owned HTTP responses and wait for
  children on shutdown. Stalled video closes the process and session.
- ProbeManager shares an in-flight probe by source, cancels it only when
  all subscribers leave and caches successful results with bounded size and
  TTL. Changed sources get a different cache key. Replacing file contents at
  the same path may require waiting for the cache TTL.
- Web playback client IDs are random per tab. The sequence is monotonically
  increasing, so an older request cannot supersede a newer one.
  POST /api/sessions accepts optional clientId and sequence.
  DELETE /api/playback/:clientId?sequence=N cancels the current owner and
  rejects late older generations. Existing ESP32 clients use the original
  unowned session endpoints; they do not need a firmware update.
- Browser PlaybackController aborts obsolete requests/stream readers,
  clears media and object URLs, switches immediately on a new channel
  while watching, and retries recoverable errors at most twice.
- Existing profiles, channel data, playlist import and optional PCM audio
  are unchanged; an extra esp32-low profile provides 320x240 at 12 fps.
  No transcoding reuse/fanout or new infrastructure was introduced.
- /api/system includes real slot utilization, probe/stream queue lengths,
  active states, history count, cache hit/miss/coalescing counts, peak
  slots, last startup latency and exit signal/code. Structured logs contain
  session/client/channel IDs only, not source URLs.
- The prototype remains trusted-LAN only; client IDs are ordering keys,
  not authentication. No additional ports or credentials are required.

## Verification (local synthetic sources only)

| Scenario | Baseline | v0.4 |
| --- | --- | --- |
| 100 rapid create/delete operations, no stream opened | 51 HTTP 201, 49 HTTP 429 | 100 HTTP 201, 0 HTTP 429 |
| 100 real channel switches, first complete JPEG | Not measured | 100 successful, final p50 659 ms, p95 766 ms |
| FFmpeg slots during sequential stress test | Not measured | Peak 1; 0 after stop |
| 20 rapid selections | Race possible from source inspection | Latest generation wins in integration/controller tests |
| PCM + X-PTS-Ms | Existing feature | Contract verified |
| Existing regression tests | 15 passed | 15 passed |
| Complete v0.4 suite | — | 31/31 passed (including shutdown and cancelled queue) |

Synthetic sources and a local HTTP server only; no external IPTV streams
were fetched or played. Timing is from the execution environment, NOT an
HP ProDesk benchmark or live IPTV SLA. FFmpeg startup and actual upstream
HLS buffering vary. Slot counts are process counts, not OS thread counts.
The first run measured p50 700 ms, p95 819 ms. The previous code was not benchmarked end-to-end; do not claim a latency
improvement percentage or RAM reduction without matching measurements.
Browser end-to-end execution could not be completed because the installed
Chromium wrapper has no executable binary. Browser controller logic was
unit tested; MP4 and MJPEG outputs were decoded in existing integration
tests. Physical ESP32 playback and audio synchronization still require
hardware verification. The Dockerfile now copies streaming.mjs; the Docker
image itself was not built in this environment.

## Deployment

Review and merge the feature branch before deploying if desired. The
actual deployment branch may differ; do not discard uncommitted changes.

1. Inspect git status and the existing systemd user service. Record the
   current commit and back up configured DATA_DIR/channels.json before
   switching code. Preserve media/, service environment and port.
2. Fetch and switch to the reviewed branch (or merged main).
3. Run npm test on a development machine or a maintenance window.
4. Restart the existing service and check journal /api/system.
   Use the actual port and interface configured in the unit.
5. First test Motion test and Color bars; then test authorized channels
   and PCM-capable ESP32 firmware if used.

Rollback: stop the service, switch back to the previously recorded commit
(or previous deployment directory), restart. No channel data migration
is required. Do not use git reset --hard or delete the data directory.

Example for a clean clone where main is the current deployment:

    cd ~/apps/minitv
    git status --short
    git rev-parse HEAD
    cp -a data/channels.json ~/channels-minitv-v03-backup.json
    git fetch origin
    git switch --track origin/feature/streaming-optimization
    systemctl --user restart minitv
    journalctl --user -u minitv -f

If using external DATA_DIR, back up that file instead. If the branch already
exists locally, use git switch feature/streaming-optimization and fast-forward
only. No deployment actions have been performed on the user's Ubuntu Server.
