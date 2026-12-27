# Y900 internal display controls

The TB522FU display page runs on niri. Match the board marker, DSI-1, the
275 × 183 mm size and an advertised 3840 × 2560 mode before changing the UI.
Keep the compositor identifier, serial, saved profiles and output keys intact.
The panel has a zero-length EDID on loom10. With missing make, model and serial,
the card uses the board label `Lenovo Y900 13 · DSI-1`. It never supplies an EDID.

**Settings → Display → Desktop resolution (scaling)** (设置 → 显示 → 桌面分辨率（缩放）)
chooses from 13 exact 3∶2 workspaces using niri's existing scales. Portrait
swaps the axes. At 2.5× the workspace is 1536 × 1024. At 2× it is 1920 × 1280.
Only the pending scale changes. The panel still scans 3840 × 2560.

The WLR backend [marks support when it receives an adaptive-sync event](../../../core/internal/server/wlroutput/manager.go#L165-L170).
niri can report a request with no connector capability. A note explains this
when niri reports `vrr_supported=false`. The switch stays under user control.

## Capability-gated discrete refresh (local experiment)

The deployed overlay from `c2e2e17` still says “等效桌面尺寸”.
The local wording change in `33173f8` labels the same scaling-only behavior.
There is no separate low-resolution toggle.

Do not deploy this experiment before validating the compositor and seamless
60/120 Hz transitions. The existing variable refresh row exposes the new
behavior only if the matched panel has both native modes and niri reports
`y900_dfps` with a boolean `enabled` and a matching `manual_millihz`.
The optional boolean `fault` indicates a suspended policy. Older niri builds
keep the original controls. External monitors retain their own VRR behavior.

* On writes the existing `variable-refresh-rate` setting. Niri handles
  60 Hz at rest and 120 Hz during touch, scrolling or motion. The two fixed
  timings do not use hardware VRR. Existing on-demand settings remain visible
  until the user chooses On or Off. Profile matching treats on-demand as
  DFPS off, including profiles with a stored VRR flag.
* Automatic switching pauses while a second output is active. DMS keeps
  the panel's fixed rate and switch unchanged and omits their temporary
  commands. External monitor controls and layout edits stay available.
  To change the panel rate or switch, first disable the external display
  and apply. A profile that changes these settings while using or enabling
  another display is rejected before sending commands. A connected but
  disabled monitor alone does not prevent panel edits.
* Off restores the fixed mode. Selecting a mode queues Off and the new rate
  together. Transitions to or from 30, 90 or 144 Hz may still flicker.
  After a fault, apply Off or select a fixed mode. If niri still reports a
  fault with the policy off, the warning stays visible and only the
  automatic control is disabled. Manual mode selection remains available.
  Opening the panel card and applying changes refresh niri IPC even without
  a WLR mode event. No background polling is needed.
* `NiriService` reads JSON directly from `niri msg -j outputs`. This niri
  revision has no IPC output-change event. While the Y900 card is visible,
  DMS subscribes to the session bus `org.gnome.Mutter.DisplayConfig` signal
  `MonitorsChanged`. A one-shot debounce coalesces notifications before
  reading the snapshot, including faults without WLR mode changes. This
  requires niri's D-Bus display service and the DMS D-Bus connection.
  Otherwise reopen the card to refresh. The WLR backend supplies connector
  modes. The settings model uses the manual rate for the mode row, profiles,
  rollback and `outputs.kdl`. Niri's `current_mode` reflects the KMS mode.
  A late driver fault makes physical refresh uncertain. The shell's separate
  battery/AC refresh overrides skip this panel while the capability exists,
  including fixed mode. All refresh and verification timers are one-shot.
  No helper stays running.
* On startup, automatic profile selection waits for board identification
  and the niri snapshot when necessary. A legacy response without the
  extension uses the original profile logic. If the extension is present
  but the manual mode, panel dimensions or mode list cannot yet be matched,
  wait for a coherent snapshot. Battery sync also skips this panel during
  the wait. Once both WLR and niri list only the managed panel, display
  events no longer restart the battery sync timer. Power and profile
  events still run. A timeout skips the automatic
  write instead of saving a temporary scanout rate. A late snapshot repairs
  an early rollback copy once. If the identified tablet still lacks a
  snapshot, Apply and profile creation request one and ask you to retry.
  A changed output set invalidates outstanding validation and reload callbacks.
  After hotplug, DMS requests a fresh niri snapshot when its connector
  names differ from WLR, even while the card is closed. Both lists must
  agree before a panel transaction begins.
* After re-enabling the panel, WLR may report scanout while niri still
  reports a disabled output (`current_mode: null`). DMS requests a fresh
  snapshot and holds profile and battery changes for that panel. A live
  legacy niri snapshot still uses the normal controls. While the panel
  is disabled, profile capture preserves its saved KDL mode if it remains
  in the advertised mode list.

### Apply, confirm and recover

Choose the fixed fallback and the desired switch state, then press **Apply**.
DMS validates the generated KDL, sends temporary commands and reads the
connector set, fixed rate, switch, scanout and fault from niri. A pending
presentation is retried by reading up to six snapshots within a deadline.
The mode command is never retried. A fault, timeout or missing health bit
blocks confirmation. Inspect the current layout after a failure, since some
temporary commands may already have succeeded.

**Revert** and preview expiry first read back the preview, including the
accepted policy, scanout and fault state. If this fails or the outputs or
edits have changed, DMS skips the restore command. Otherwise it requests
the original settings once and verifies the result using the same bounded
readback. Failure at either stage leaves the saved configuration alone.
Inspect the live layout after an error. A temporary mode may still be
active. Do not force a full modeset to recover from a fault.
**Confirm** checks the panel again before invoking the standard DMS writer.
Edits, Discard or a changed connector set invalidate older callbacks.
After writing, DMS requires a successful reload command, a successful niri
config notification and fresh panel readback before saving the profile.
The notification has no transaction ID. Avoid concurrent edits from other
tools. An issued file write cannot be recalled. If the post-write check
fails, inspect `outputs.kdl` and the active monitors before applying again.
These checks cannot establish flicker, physical timing or power savings.

Before release, test both event arrival orders, apply and revert each fixed
mode, leave an edit pending across several transitions and change only scale.
With a second display active, disable the panel, capture a profile and
check its fixed mode. Re-enable the panel and check that neither a stale
disabled snapshot nor the first WLR scanout replaces the saved choice.
Verify the manual rate in the profile and KDL, check a second monitor, and
test the fault message. Verify scanout and flicker independently on hardware.

## Rendering resolution for the current login

On the identified panel, a niri output with `y900_render` replaces the
scaling presets with **渲染分辨率** (Rendering resolution). The separate
scale row stays available. An older snapshot without the extension retains
the 13 workspace presets. Use the matching niri CLI in DMS because a legacy
CLI can discard new IPC fields while serializing `msg -j outputs`.

Start with the internal panel alone, SDR, 3840 × 2560 at a fixed 120 Hz.
Turn variable refresh and panel color calibration off and apply those settings first. Choose
**节能 1920 × 1280** for hardware enlargement to native scanout or
**原生 3840 × 2560** to restore full rendering. The choice takes effect
immediately. Apply, Cancel and profiles do not save or undo it. A new
login starts native. Power savings depend on the application. Restore
native rendering before changing the panel rate, enabling automatic
switching or applying a color LUT. Workspace scaling stays independent.

The four boolean fields are `half`, `available`, `pending` and `fault`.
The row follows `half`. A fresh preflight must allow entry, with no pending
request or fault. Native restoration remains possible when availability
is lost or a fault is latched. DMS sends at most one
`niri msg output DSI-1 render-resolution 1920x1280` or the corresponding
`3840x2560` request. It waits for up to six readbacks within a shared
three-second deadline. A timeout leaves the actual result uncertain.
Check the live output again before retrying. The existing display signal
refreshes the card when niri restores native rendering automatically.

On hardware, check both directions, unchanged saved settings and logical
scale, touch and cursor mapping, rotation, continuous apps, incompatible
mode changes, external output hotplug and native rendering on next login.
The offline tests simulate IPC only.

## Check and stage

From the checkout root, run the model tests, synthetic KDL round trips and
Qt tests. The model tests simulate a preview fault and a read timeout on
each side of Revert, a stale preview and a delayed fixed scanout. Check for
zero commands on failed preflight and one attempt after a healthy preview.
The service tests combine command ordering, staged KDL and readback
with synthetic transport errors. The Qt 6 tests simulate a pending frame
followed by success, failure or timeout without a running compositor.

```sh
node --test quickshell/tests/output-model.test.mjs
node contrib/y900/display/tests/test-niri-config.mjs
qmltestrunner -platform offscreen -input contrib/y900/display/tests
```

For parser validation on a development host with the target niri build,
pass `--emit NEW_DIRECTORY` to the second command. Its parent must exist
and the target must be new. Run `niri validate -c` on each emitted KDL.
The fixtures exercise all five fixed rates, both temporary scanout rates,
an external monitor and on-demand VRR. They contain no live settings.

The optional user override targets `dux-shell-touch 1:2.2.0.r6408.g1bd3f236-1`.
Apply it from the checkout root only on the matching Y900 login after the
packaged shell has populated its cache. Inspect any existing overrides first.

```sh
base="$HOME/.local/share/tb522fu-dux-display"
units="$HOME/.config/systemd/user/dms.service.d"
install -d -m 0700 "$base" "$units"
install -m 0600 contrib/y900/display/launch.py quickshell/Common/OutputModel.js \
  quickshell/Services/RefreshRateService.qml \
  quickshell/Modules/Settings/DisplayConfig/OutputCard.qml \
  quickshell/Modules/Settings/DisplayConfig/DisplayConfigState.qml "$base/"
install -m 0600 contrib/y900/display/95-tb522fu-display.conf "$units/"
systemctl --user daemon-reload
```

Use the next normal login to apply the override. The Python launcher checks
the package, cache revision and four original source digests. It merges
the QML into a private service runtime directory, then replaces itself with
the Dux service. No additional process or polling timer stays active.
The packaged UI remains the fallback on a mismatch. Check the user journal
for `Y900 display UI: ready` and verify `dms.service` and
`tb522fu-ambient.service` after startup. Leave the runtime directory alone.

To revert the policy, apply Off and verify the fixed rate first. Removing
only the shell overlay leaves the compositor setting intact. To revert the
overlay, remove only the installed `95-tb522fu-display.conf`, run
`systemctl --user daemon-reload` and return through the normal login.
After verifying the packaged shell, remove the five override files from
the private directory. If you manually changed the scale, restore that
preference separately in Settings.
