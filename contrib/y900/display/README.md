# Y900 internal display controls

The TB522FU display page runs on niri. Match the board marker, DSI-1, the
275 × 183 mm size and an advertised 3840 × 2560 mode before changing the UI.
Keep the compositor identifier, serial, saved profiles and output keys intact.
The panel has a zero-length EDID on loom10. With missing make, model and serial,
the card uses the board label `Lenovo Y900 13 · DSI-1`. It never supplies an EDID.

**Settings → Display → Logical desktop size** (设置 → 显示 → 等效桌面尺寸)
chooses from 13 exact 3∶2 workspaces using niri's existing scales. Portrait
swaps the axes. At 2.5× the workspace is 1536 × 1024. At 2× it is 1920 × 1280.
Only the pending scale changes. The panel still scans 3840 × 2560.

The WLR backend [marks support when it receives an adaptive-sync event](../../../core/internal/server/wlroutput/manager.go#L165-L170).
niri can report a request with no connector capability. A note explains this
when niri reports `vrr_supported=false`. The switch stays under user control.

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
