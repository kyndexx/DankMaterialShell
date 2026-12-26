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

## Planned controls after hardware validation

The deployed overlay from `c2e2e17` still says “等效桌面尺寸”.
The local wording change in `33173f8` labels the same scaling-only behavior.
There is no separate low-resolution toggle.

1. Validate seamless mode changes first. Only on the matched Y900 panel,
   reuse the variable refresh row for **discrete** switching between 60 Hz
   when idle and 120 Hz during interaction or sustained movement. Explain
   this behavior beside the control. Off must restore the user's saved fixed
   rate. Automatic mode reports must never replace that saved choice.
   Keep external displays and hardware VRR capability reporting unchanged.
2. After validating real compositor rendering and DPU enlargement, replace
   the scaling preset row with “渲染分辨率” (Rendering resolution). Offer
   3840 × 2560 by default and 1920 × 1280 on request. Keep the separate
   scale row and the native panel mode. Verify return to full rendering
   before enabling this selector.

Keep each row unchanged until its own path has passed validation. Neither planned feature is enabled by this overlay.

## Check and stage

From this checkout run `node --test quickshell/tests/output-model.test.mjs`.
Check matching and mismatching outputs, all eight transforms, the saved key,
the number of choices and the scale sent to niri.

The optional user override targets `dux-shell-touch 1:2.2.0.r6408.g1bd3f236-1`.
Apply it from the checkout root only on the matching Y900 login after the
packaged shell has populated its cache. Inspect any existing overrides first.

```sh
base="$HOME/.local/share/tb522fu-dux-display"
units="$HOME/.config/systemd/user/dms.service.d"
install -d -m 0700 "$base" "$units"
install -m 0600 contrib/y900/display/launch.py quickshell/Common/OutputModel.js \
  quickshell/Modules/Settings/DisplayConfig/OutputCard.qml \
  quickshell/Modules/Settings/DisplayConfig/DisplayConfigState.qml "$base/"
install -m 0600 contrib/y900/display/95-tb522fu-display.conf "$units/"
systemctl --user daemon-reload
```

Use the next normal login to apply the override. The Python launcher checks
the package, cache revision and three original source digests. It merges
the QML into a private service runtime directory, then replaces itself with
the Dux service. No additional process or polling timer stays active.
The packaged UI remains the fallback on a mismatch. Check the user journal
for `Y900 display UI: ready` and verify `dms.service` and
`tb522fu-ambient.service` after startup. Leave the runtime directory alone.

To revert, remove only the installed `95-tb522fu-display.conf`, run
`systemctl --user daemon-reload` and return through the normal login.
After verifying the packaged shell, remove the four override files from
the private directory. If you manually changed the scale, restore that
preference separately in Settings.
