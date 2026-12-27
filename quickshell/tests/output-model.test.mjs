import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";

const fixtures = new URL("fixtures/outputs/", import.meta.url);
const text = name => readFileSync(new URL(name, fixtures), "utf8");
const json = name => JSON.parse(text(name));
const plain = value => value === undefined ? null : JSON.parse(JSON.stringify(value));
const clone = value => JSON.parse(JSON.stringify(value));
const rounded = values => values.map(v => Math.round(v * 1000) / 1000);

const context = vm.createContext({});
vm.runInContext(readFileSync(new URL("../Common/OutputModel.js", import.meta.url), "utf8").replace(/^\.pragma.*$/m, ""), context);
const model = new Proxy(context, { get: (target, name) => (...args) => plain(target[name](...args)) });

const wlr = json("wlr-outputs.json");
const monitors = json("monitors.json");
const modeSamples = json("modes.json");
const live = plain(model.outputsFromWlr(wlr.outputs, {}));
const dell = { make: "Dell Inc.", model: "DELL U2720Q", serial: "ABC123" };
const boe = { make: "BOE", model: "0x0A1B", serial: "" };
const transformNames = ["Normal", "90", "180", "270", "Flipped", "Flipped90", "Flipped180", "Flipped270"];

test("transform lookups fall back to Normal and only our spelling counts as rotated", () => {
    assert.deepEqual([-1, "1"].map(i => model.transformName(i)), ["Normal", "Normal"]);
    assert.equal(model.transformIndex("bogus"), 0);
    assert.equal(model.niriTransform("bogus"), "normal");
    assert.deepEqual(transformNames.filter(n => model.isRotated(n)), ["90", "270", "Flipped90", "Flipped270"]);
    assert.equal(model.isRotated("flipped-90"), false);
});

test("identifier rules: niri appends the serial or Unknown, hyprland uses desc: without commas, hyprland profile keys keep the serial without Unknown", () => {
    assert.equal(model.niriIdentifier(dell, "DP-1", "system"), "DP-1");
    assert.equal(model.niriIdentifier(dell, "DP-1", "model"), "Dell Inc. DELL U2720Q ABC123");
    assert.equal(model.niriIdentifier(boe, "DP-1", "model"), "BOE 0x0A1B Unknown");
    assert.equal(model.hyprlandIdentifier(dell, "DP-1", "model"), "desc:Dell Inc. DELL U2720Q ABC123");
    assert.equal(model.hyprlandIdentifier({ make: "Foo, Inc.", model: "Bar, 27", serial: "S,1" }, "DP-1", "model"), "desc:Foo Inc. Bar 27 S1");
    assert.equal(model.hyprlandIdentifier(boe, "DP-1", "model"), "desc:BOE 0x0A1B");
    assert.equal(model.hyprlandIdentifier(dell, "DP-1", "system"), "DP-1");
    assert.equal(model.profileIdentifier(dell, "DP-1", "model", "niri"), "Dell Inc. DELL U2720Q ABC123");
    assert.equal(model.profileIdentifier(dell, "DP-1", "model", "hyprland"), "Dell Inc. DELL U2720Q ABC123");
    assert.equal(model.profileIdentifier(boe, "DP-1", "model", "hyprland"), "BOE 0x0A1B");
    assert.equal(model.profileIdentifier(boe, "DP-1", "model", "mango"), "BOE 0x0A1B");
    assert.equal(model.profileIdentifier({ make: "", model: "X", serial: "1" }, "DP-1", "model", "niri"), "DP-1");
    assert.equal(model.profileIdentifier(dell, "DP-1", "system", "niri"), "DP-1");
});

test("niri kdl parser: top-level off disables, nested off does not, on-demand vrr, raw transform spelling, max-bpc kept", () => {
    const parsed = plain(model.parseNiriOutputs(text("niri-outputs.kdl")));
    assert.deepEqual(Object.keys(parsed), ["DP-1", "HDMI-A-1", "eDP-1", "Dell Inc. DELL U2720Q ABC123"]);
    assert.deepEqual(parsed["DP-1"], { name: "DP-1", disabled: false, logical: { x: 0, y: 0, scale: 1.25, transform: "90" }, modes: [{ width: 2560, height: 1440, refresh_rate: 143998 }], current_mode: 0, vrr_enabled: true, vrr_on_demand: true, vrr_supported: true, drm_lease: false });
    assert.equal(parsed["HDMI-A-1"].disabled, true);
    assert.equal(parsed["eDP-1"].disabled, false);
    assert.deepEqual([parsed["eDP-1"].vrr_enabled, parsed["eDP-1"].vrr_on_demand, parsed["eDP-1"].max_bpc], [true, false, 10]);
    assert.deepEqual(parsed["Dell Inc. DELL U2720Q ABC123"].logical, { x: -2560, y: 0, scale: 1.5, transform: "flipped-90" });
    assert.deepEqual([parsed["HDMI-A-1"].max_bpc, parsed["Dell Inc. DELL U2720Q ABC123"].max_bpc, model.parseNiriOutputs('output "X" {\n max-bpc 6 /* x */\n}')["X"].max_bpc], [8, 12, 6]);
});

test("niri kdl parser: commented-out headers, braces in comments and strings, nested block comments and slashdash nodes are not outputs", () => {
    const parse = src => plain(model.parseNiriOutputs(src));
    const scales = src => Object.fromEntries(Object.entries(parse(src)).map(([name, output]) => [name, output.logical.scale]));
    assert.deepEqual(scales('// output "DP-9" {\noutput "DP-1" {\n    // }\n    scale 1.5\n}'), { "DP-1": 1.5 });
    assert.deepEqual(scales('/-output "DP-9" {\n    scale 3\n}\noutput "DP-1" {\n    /* a /* b */ scale 3 */\n    scale 1.25\n}'), { "DP-1": 1.25 });
    assert.deepEqual(scales('spawn-at-startup "sh" "-c" r#"printf \'"\' /*"#\nspawn-at-startup #"x" }"#\noutput "DP-1" {\n    scale 1.5\n}'), { "DP-1": 1.5 });
    assert.deepEqual(scales('output "Odd {name}" {\n    mode "1920x1080@60" // }\n    scale 2\n}\noutput "DP-1" {\n    scale 1\n}'), { "Odd {name}": 2, "DP-1": 1 });
});

test("hyprland conf lines only parse for 1.x profile migration: extras, disable line, desc name, trailing space, mirror, bare line skipped", () => {
    assert.deepEqual(Object.keys(plain(model.parseHyprlandOutputs(text("hyprland-monitors.conf")))), []);
    const parsed = plain(model.parseHyprlandConfProfile(text("hyprland-monitors.conf")));
    assert.deepEqual(Object.keys(parsed), ["DP-1", "HDMI-A-1", "desc:Dell Inc. DELL U2720Q ABC123", "eDP-1", "DP-2"]);
    assert.deepEqual(parsed["DP-1"].logical, { x: 0, y: 0, scale: 1.25, transform: "90" });
    assert.equal(parsed["DP-1"].vrr_enabled, true);
    assert.deepEqual(parsed["HDMI-A-1"], { name: "HDMI-A-1", logical: { x: 0, y: 0, scale: 1, transform: "Normal" }, modes: [], current_mode: -1, vrr_enabled: false, vrr_supported: false });
    assert.equal(parsed["desc:Dell Inc. DELL U2720Q ABC123"].logical.transform, "Flipped90");
    assert.equal(parsed["eDP-1"].mirror, "DP-1");
    assert.deepEqual(parsed["DP-2"].modes, [{ width: 1920, height: 1080, refresh_rate: 60000 }]);
});

test("hyprland lua parser: quoted and long-bracket strings, hdr fields, mode-less lines, apostrophe names", () => {
    const parsed = plain(model.parseHyprlandOutputs(text("hyprland-monitors.lua")));
    assert.deepEqual(Object.keys(parsed), ["DP-1", "HDMI-A-1", "desc:Dell Inc. DELL U2720Q ABC123", "eDP-1", "DP-2", "DP-3", "it's"]);
    assert.deepEqual(parsed["DP-1"].hyprlandSettings, { bitdepth: 10, colorManagement: "hdr", sdrBrightness: 1.2, sdrSaturation: 0.9, supportsWideColor: true, supportsHdr: false, sdrEotf: "gamma22", icc: "/home/u/profile with spaces.icc", sdrMinLuminance: 0.005, sdrMaxLuminance: 200, minLuminance: 0.001, maxLuminance: 1000, maxAvgLuminance: 400, vrr: 2 });
    assert.deepEqual([parsed["HDMI-A-1"].hyprlandSettings, parsed["HDMI-A-1"].current_mode], [{ disabled: true }, -1]);
    assert.deepEqual([parsed["eDP-1"].current_mode, parsed["eDP-1"].mirror], [-1, "DP-1"]);
    assert.deepEqual([parsed["DP-3"].vrr_enabled, parsed["DP-3"].vrr_supported, parsed["DP-3"].hyprlandSettings], [true, true, { vrr: 2 }]);
    assert.equal(parsed["it's"].modes[0].width, 1920);
    assert.equal(model.parseHyprlandLuaMonitorLine("monitor=DP-1,disable"), null);
    assert.equal(model.parseHyprlandLuaMonitorLine("hl.monitor({ scale = 1 })"), null);
});

test("mango parser: anchors stripped, defaults filled, nameless rule skipped, out-of-range rotation is Normal", () => {
    const parsed = plain(model.parseMangoOutputs(text("mango-monitors.conf")));
    assert.deepEqual(Object.keys(parsed), ["DP-1", "eDP-1", "HDMI-A-1", "DP-2", "DP-3"]);
    assert.deepEqual(parsed["DP-1"], { name: "DP-1", logical: { x: 0, y: 0, scale: 1.25, transform: "90" }, modes: [{ width: 2560, height: 1440, refresh_rate: 143998 }], current_mode: 0, vrr_enabled: true, vrr_supported: true });
    assert.deepEqual(parsed["eDP-1"].modes, [{ width: 1920, height: 1080, refresh_rate: 60000 }]);
    assert.deepEqual([parsed["DP-2"].logical.transform, parsed["DP-2"].modes[0].refresh_rate], ["Flipped270", 59950]);
    assert.equal(parsed["DP-3"].logical.transform, "Normal");
});

test("wlr snapshot normalizes modes and vrr, disabled heads keep a 1920x1080 viewport, hyprland live geometry overrides", () => {
    assert.deepEqual(Object.keys(live), ["DP-1", "eDP-1", "HDMI-A-1"]);
    assert.deepEqual(live["DP-1"], { name: "DP-1", enabled: true, make: "Dell Inc.", model: "DELL U2720Q", serial: "ABC123", modes: [{ id: 0, width: 3840, height: 2160, refresh_rate: 60000, preferred: true }, { id: 1, width: 3840, height: 2160, refresh_rate: 59997, preferred: false }, { id: 2, width: 1920, height: 1080, refresh_rate: 60000, preferred: false }], current_mode: 1, vrr_supported: true, vrr_enabled: true, logical: { x: 0, y: 0, width: 3840, height: 2160, scale: 1.5, transform: "Normal" } });
    assert.deepEqual([live["HDMI-A-1"].current_mode, live["HDMI-A-1"].logical], [-1, { x: 0, y: 0, width: 1920, height: 1080, scale: 1, transform: "Normal" }]);
    const withLive = plain(model.outputsFromWlr(wlr.outputs, wlr.liveMonitors));
    assert.deepEqual(withLive["eDP-1"].logical, { x: 2600, y: 10, width: 1920, height: 1200, scale: 1.6, transform: "90" });
    assert.deepEqual(withLive["DP-1"], live["DP-1"]);
});

test("current output set and fingerprints follow the naming mode", () => {
    assert.deepEqual(model.currentOutputSet(live, "system", "niri"), ["DP-1", "HDMI-A-1", "eDP-1"]);
    assert.deepEqual(model.currentOutputSet(live, "model", "niri"), ["BOE 0x0A1B Unknown", "Dell Inc. DELL U2720Q ABC123", "LG Electronics LG ULTRAGEAR 0x0001"]);
    assert.deepEqual(model.currentOutputSet(live, "model", "hyprland"), ["BOE 0x0A1B", "Dell Inc. DELL U2720Q ABC123", "LG Electronics LG ULTRAGEAR 0x0001"]);
    assert.deepEqual(monitors.configurations.map(c => model.configFingerprint(c)), ["DP-1+eDP-1", "BOE 0x0A1B Unknown+Dell Inc. DELL U2720Q ABC123", "desc:Dell Inc. DELL U2720Q", "DP-1+DP-9", "DP-1+eDP-1"]);
    assert.equal(model.outputSetFingerprint(["b", "a", "c"]), "a+b+c");
});

test("profile lookup: named profiles win over auto ones, autoOnly skips named, order-insensitive sets", () => {
    assert.equal(model.findConfigEntryById(monitors, "profile_all_off").index, 3);
    assert.equal(model.findConfigEntryById(monitors, "nope"), null);
    assert.equal(model.findConfigEntryById({}, "x"), null);
    assert.equal(model.findConfigEntryByFingerprint(monitors, ["DP-1", "eDP-1"], false).entry.id, "profile_named_same_set");
    assert.equal(model.findConfigEntryByFingerprint(monitors, ["eDP-1", "DP-1"], false).entry.id, "profile_named_same_set");
    assert.equal(model.findConfigEntryByFingerprint(monitors, ["DP-1", "eDP-1"], true).entry.id, "auto_1a2b3c");
    assert.equal(model.findConfigEntryByFingerprint(monitors, ["Dell Inc. DELL U2720Q ABC123", "BOE 0x0A1B Unknown"], false).entry.id, "profile_1700000000000_abc1234");
    assert.equal(model.findConfigEntryByFingerprint(monitors, ["Dell Inc. DELL U2720Q ABC123", "BOE 0x0A1B Unknown"], true), null);
    assert.equal(model.findConfigEntryByFingerprint(monitors, ["nope"], false), null);
});

test("profile keys match live outputs by name, desc prefix and make, model and serial", () => {
    const matches = key => Object.keys(live).filter(name => model.profileKeyMatchesOutput(key, live[name], name, "model", "hyprland"));
    assert.deepEqual(matches("DP-1"), ["DP-1"]);
    assert.deepEqual(matches("desc:Dell Inc. DELL U2720Q ABC123"), ["DP-1"]);
    assert.deepEqual(matches("desc:Dell Inc. DELL U2720Q"), ["DP-1"]);
    assert.deepEqual(matches("desc:Dell"), ["DP-1"]);
    assert.deepEqual(matches("Dell Inc. DELL U2720Q ABC123"), ["DP-1"]);
    assert.deepEqual(matches("Dell Inc. DELL U2720Q"), []);
    assert.deepEqual(matches("desc:BOE 0x0A1B"), ["eDP-1"]);
    assert.deepEqual(matches("desc:DELL U2720Q"), []);
});

test("hyprland profiles keep identical monitors apart and still match after the connectors renumber", () => {
    const philips = (name, serial, x) => ({ name, make: "Philips Consumer Electronics Company", model: "PHL 243V7", serial, logical: { x, y: 0 } });
    const docked = { "eDP-1": { name: "eDP-1", make: "BOE", model: "0x0A1B", serial: "" }, "DP-3": philips("DP-3", "0x000027A0", 0), "DP-5": philips("DP-5", "0x00002791", 1920) };
    const set = model.currentOutputSet(docked, "model", "hyprland");
    assert.equal(new Set(set).size, 3);
    const entry = { id: "auto_x", name: "", outputs: Object.fromEntries(set.map(id => [id, {}])) };
    const redocked = { "eDP-1": docked["eDP-1"], "DP-4": { ...docked["DP-5"], name: "DP-4" }, "DP-7": { ...docked["DP-3"], name: "DP-7" } };
    assert.equal(model.findConfigEntryByFingerprint({ configurations: [entry] }, model.currentOutputSet(redocked, "model", "hyprland"), false).entry.id, "auto_x");
    const owners = Object.keys(entry.outputs).map(key => Object.keys(redocked).filter(name => model.profileKeyMatchesOutput(key, redocked[name], name, "model", "hyprland")));
    assert.deepEqual(owners.map(o => o.length), [1, 1, 1]);
});

test("units sharing make, model and serial are keyed by connector, and a stale key they all answer to is not applied", () => {
    const tv = name => ({ name, make: "LG Electronics", model: "LG TV SSCR2", serialNumber: "0x01010101", modes: [] });
    const twins = model.outputsFromWlr([tv("HDMI-A-1"), tv("HDMI-A-2"), wlr.outputs[0]], {});
    for (const compositor of ["hyprland", "niri", "sway"])
        assert.deepEqual(model.currentOutputSet(twins, "model", compositor).filter(id => id.startsWith("HDMI")), ["HDMI-A-1", "HDMI-A-2"]);
    assert.deepEqual([model.hyprlandIdentifier(twins["HDMI-A-2"], "HDMI-A-2", "model"), model.niriIdentifier(twins["HDMI-A-2"], "HDMI-A-2", "model")], ["HDMI-A-2", "HDMI-A-2"]);
    assert.equal(model.hyprlandIdentifier(twins["DP-1"], "DP-1", "model"), "desc:Dell Inc. DELL U2720Q ABC123");
    const stale = { outputs: { "desc:LG Electronics LG TV SSCR2 0x01010101": { disabled: true }, "LG Electronics LG TV SSCR2 0x01010101": {}, "HDMI-A-2": { disabled: true }, "Dell Inc. DELL U2720Q ABC123": {} } };
    const applied = mode => Object.keys(model.outputsDataFromConfigEntry(stale, twins, mode, "hyprland"));
    assert.deepEqual(applied("model"), ["HDMI-A-2", "Dell Inc. DELL U2720Q ABC123"]);
    assert.equal(applied("system").includes("desc:LG Electronics LG TV SSCR2 0x01010101"), false);
});

test("legacy hyprland profile keys gain the serial only when the profile is exactly the connected models", () => {
    const legacy = { "Dell Inc. DELL U2720Q": { mode: "a" }, "BOE 0x0A1B": { mode: "b" }, "LG Electronics LG ULTRAGEAR": { mode: "c" } };
    const migrate = (outputs, keys = legacy, mode = "model") => {
        const entry = { outputs: clone(keys) };
        return [model.migrateHyprlandProfileKeys(entry, outputs, mode), entry.outputs];
    };
    const [changed, migrated] = migrate(live);
    assert.equal(changed, true);
    assert.deepEqual(migrated["Dell Inc. DELL U2720Q ABC123"], { mode: "a" });
    assert.equal("Dell Inc. DELL U2720Q" in migrated, false);
    assert.deepEqual(migrated["BOE 0x0A1B"], { mode: "b" });

    const untouched = (outputs, keys, mode) => assert.deepEqual(migrate(outputs, keys, mode), [false, keys ?? legacy]);
    untouched({ "DP-1": live["DP-1"], "eDP-1": live["eDP-1"] }, { "Dell Inc. DELL U2720Q": {}, "BOE 0x0A1B": {}, "Acme Other": {} });
    untouched({ a: live["DP-1"], b: { ...live["DP-1"], serial: "XYZ" } }, { "Dell Inc. DELL U2720Q": {} });
    untouched(live, legacy, "system");
});

test("ensureEnabledOutput re-enables the first real live output of an all-disabled profile and leaves virtual-only profiles alone", () => {
    const allOff = clone(monitors.configurations[3]);
    assert.equal(model.ensureEnabledOutput(allOff, live, "system", "niri"), true);
    assert.equal(allOff.outputs["DP-1"].disabled, undefined);
    assert.equal(allOff.outputs["DP-9"].disabled, true);
    assert.equal(model.ensureEnabledOutput(clone(monitors.configurations[1]), live, "model", "niri"), false);
    assert.equal(model.ensureEnabledOutput({ outputs: {} }, live, "system", "niri"), false);
    const virtualOutputs = { "Virtual-1": { name: "Virtual-1", make: "", model: "" } };
    const virtualEntry = { outputs: { "Virtual-1": { disabled: true } } };
    assert.equal(model.ensureEnabledOutput(virtualEntry, virtualOutputs, "system", "niri"), false);
    assert.equal(virtualEntry.outputs["Virtual-1"].disabled, true);
    assert.deepEqual([model.profileOutputIsReal("DP-1", live, "system", "niri"), model.profileOutputIsReal("Virtual-1", virtualOutputs, "system", "niri"), model.profileOutputIsReal("DP-9", live, "system", "niri"), model.profileOutputIsReal("Dell Inc. DELL U2720Q ABC123", live, "model", "niri")], [true, false, true, true]);
});

test("profile entries expand against live modes and match the live layout only when geometry agrees", () => {
    const desk = plain(model.outputsDataFromConfigEntry(monitors.configurations[1], live, "model", "niri"));
    assert.deepEqual(Object.keys(desk), ["Dell Inc. DELL U2720Q ABC123", "BOE 0x0A1B Unknown"]);
    const dellEntry = desk["Dell Inc. DELL U2720Q ABC123"];
    assert.deepEqual([dellEntry.explicitIdentifier, dellEntry.configured_mode, dellEntry.current_mode, dellEntry.modes.length], [true, "3840x2160@60.000", 0, 3]);
    assert.deepEqual(dellEntry.logical, { x: 0, y: 0, scale: 2, transform: "Normal" });
    const mirror = plain(model.outputsDataFromConfigEntry(monitors.configurations[2], live, "model", "hyprland"))["desc:Dell Inc. DELL U2720Q"];
    assert.deepEqual([mirror.current_mode, mirror.mirror], [2, "eDP-1"]);
    assert.equal(model.configEntryMatchesLiveLayout(monitors.configurations[0], live, "system", "niri"), true);
    assert.equal(model.configEntryMatchesLiveLayout(monitors.configurations[1], live, "model", "niri"), false);
    assert.equal(model.configEntryMatchesLiveLayout(monitors.configurations[4], live, "system", "niri"), false);
    const wlrScale = clone(live);
    wlrScale["eDP-1"].logical.scale = Math.floor(1.3 * 256) / 256;
    assert.equal(model.configEntryMatchesLiveLayout(monitors.configurations[0], wlrScale, "system", "niri"), true);
    const otherScale = clone(live);
    otherScale["eDP-1"].logical.scale = 1.3 + 2 / 256;
    assert.equal(model.configEntryMatchesLiveLayout(monitors.configurations[0], otherScale, "system", "niri"), false);
    assert.equal(model.configEntryMatchesLiveLayout({ outputs: { "HDMI-A-1": { disabled: true } } }, live, "system", "niri"), true);
});

test("neutral config carries the backend settings for the compositor and hoists disabled out of them", () => {
    const niriSettings = { "DP-1": { vrrOnDemand: true, disabled: true }, "Dell Inc. DELL U2720Q ABC123": { focusAtStartup: true } };
    const hyprSettings = { "DP-1": { bitdepth: 10, disabled: true }, "desc:Dell Inc. DELL U2720Q ABC123": { colorManagement: "hdr" } };
    assert.deepEqual(plain(model.outputNeutralConfig("DP-1", live["DP-1"], niriSettings, hyprSettings, "system", "niri")), { mode: "3840x2160@59.997", position: { x: 0, y: 0 }, scale: 1.5, transform: "Normal", vrr: true, disabled: true, niri: { vrrOnDemand: true } });
    assert.deepEqual(plain(model.outputNeutralConfig("DP-1", live["DP-1"], niriSettings, hyprSettings, "model", "hyprland")), { mode: "3840x2160@59.997", position: { x: 0, y: 0 }, scale: 1.5, transform: "Normal", vrr: true, disabled: false, hyprland: { colorManagement: "hdr" } });
    assert.deepEqual(plain(model.outputNeutralConfig("DP-1", { ...live["DP-1"], mirror: "eDP-1" }, niriSettings, hyprSettings, "system", "hyprland")).hyprland, { bitdepth: 10, mirror: "eDP-1" });
});

test("filterDisconnectedOnly keeps saved outputs no live head matches, desc: keys resolve only on hyprland, names are trimmed", () => {
    const hyprParsed = plain(model.parseHyprlandOutputs(text("hyprland-monitors.lua")));
    assert.deepEqual(Object.keys(model.filterDisconnectedOnly(hyprParsed, live, "hyprland")), ["DP-2", "DP-3", "it's"]);
    assert.deepEqual(Object.keys(model.filterDisconnectedOnly(hyprParsed, live, "niri")), ["desc:Dell Inc. DELL U2720Q ABC123", "DP-2", "DP-3", "it's"]);
    assert.deepEqual(model.filterDisconnectedOnly(plain(model.parseNiriOutputs(text("niri-outputs.kdl"))), live, "niri"), {});
    assert.deepEqual(Object.keys(model.filterDisconnectedOnly({ " DP-1 ": { name: "DP-1" }, "DP-7 ": { name: "DP-7" } }, live, "niri")), ["DP-7 "]);
});

test("sizes: rotation swaps, niri ceils and hyprland rounds logical sizes, bounds default to 1920x1080", () => {
    assert.deepEqual(model.physicalSize(live["DP-1"]), { w: 3840, h: 2160 });
    assert.deepEqual(model.physicalSize(live["eDP-1"]), { w: 1200, h: 1920 });
    assert.deepEqual(model.physicalSize(null), { w: 1920, h: 1080 });
    assert.deepEqual(model.logicalSize(live["DP-1"], "niri"), { w: 2560, h: 1440 });
    assert.deepEqual(model.logicalSize(live["eDP-1"], "niri"), { w: 924, h: 1477 });
    assert.deepEqual(model.logicalSize({ modes: [{ width: 2560, height: 1600 }], current_mode: 0, logical: { scale: 1.75 } }, "niri"), { w: 1463, h: 915 });
    assert.deepEqual(model.logicalSize(live["eDP-1"], "hyprland"), { w: 923, h: 1477 });
    assert.deepEqual(model.logicalSize({ logical: { width: 2560, height: 1440, scale: 2, transform: "90" } }, "niri"), { w: 1440, h: 2560 });
    assert.deepEqual(model.outputBounds(live, "niri"), { minX: 0, minY: 0, maxX: 3484, maxY: 1477, width: 3484, height: 1477 });
    assert.deepEqual(model.outputBounds(live, "hyprland").maxY, 1477);
    assert.deepEqual(model.outputBounds({}, "niri"), { minX: 0, minY: 0, maxX: 1920, maxY: 1080, width: 1920, height: 1080 });
});

test("canvas: overlap ignores disabled outputs, snapping to neighbour edges, adjacent shifts on rescale, normalization to origin", () => {
    const layout = { outputs: live, disabled: { "HDMI-A-1": true }, compositor: "niri" };
    assert.equal(model.checkOverlap(layout, "eDP-1", 2560, 0, 923, 1476), false);
    assert.equal(model.checkOverlap(layout, "eDP-1", 2559, 0, 923, 1476), true);
    assert.equal(model.checkOverlap(layout, "HDMI-A-1", 0, 0, 100, 100), true);
    assert.equal(model.checkOverlap(layout, "DP-1", 0, 0, 10, 10), false);
    assert.equal(model.checkOverlap({ outputs: live, disabled: {}, compositor: "hyprland" }, "DP-1", 0, 0, 10, 10), true);
    assert.deepEqual([[2570, 30], [3000, 3000], [2400, 100], [1000, 1500], [-900, 1300]].map(([x, y]) => model.snapToEdges(layout, "eDP-1", x, y, 923, 1476)), [{ x: 2560, y: 0 }, { x: 3000, y: 3000 }, { x: 2560, y: 0 }, { x: 1000, y: 1440 }, { x: -923, y: 1440 }]);
    const issue3875 = { compositor: "niri", disabled: {}, outputs: {
        "DP-1": { modes: [{ width: 3440, height: 1440 }], current_mode: 0, logical: { x: 0, y: 0, scale: 1 } },
        "eDP-1": { modes: [{ width: 2560, height: 1600 }], current_mode: 0, logical: { x: 3440, y: 526, scale: 1.75 } },
        "DP-2": { modes: [{ width: 5120, height: 1440 }], current_mode: 0, logical: { x: 10022, y: 0, scale: 1 } }
    } };
    assert.deepEqual(model.snapToEdges(issue3875, "DP-2", 4890, -5, 5120, 1440), { x: 4903, y: 0 });
    assert.deepEqual(model.recalculateAdjacentPositions(live, {}, "DP-1", 2, "niri"), [{ name: "eDP-1", x: 1920, y: 0 }]);
    assert.deepEqual(model.recalculateAdjacentPositions(live, { "eDP-1": { position: { x: 2563, y: 5 } } }, "eDP-1", 1, "niri"), [{ name: "eDP-1", x: 2560, y: 5 }]);
    assert.deepEqual(model.recalculateAdjacentPositions(live, {}, "HDMI-A-1", 1, "niri"), []);
    assert.deepEqual(model.normalizeOutputPositions({ a: { logical: { x: -100, y: 50 } }, b: { logical: { x: 200, y: -20 } }, c: { name: "c" } }), { a: { logical: { x: 0, y: 70 } }, b: { logical: { x: 300, y: 0 } }, c: { name: "c" } });
    assert.deepEqual(model.normalizeOutputPositions({ a: { logical: { x: 40, y: 40 } } }), { a: { logical: { x: 0, y: 0 } } });
});

test("labels and scale presets: every offered scale divides the mode into whole logical pixels", () => {
    assert.deepEqual([null, { width: 1920, height: 1080, refresh_rate: 59997 }].map(m => model.formatMode(m)), ["", "1920x1080@59.997"]);
    const hd = { name: "X", modes: [{ width: 1366, height: 768, refresh_rate: 60000 }, { width: 1920, height: 1080, refresh_rate: 60000 }], current_mode: 0 };
    assert.deepEqual(rounded(model.scalePresetValues(hd, undefined, "hyprland")), [0.5, 0.667, 1, 2]);
    assert.deepEqual(model.scalePresetValues(hd, undefined, "sway"), [0.5, 1, 1.125, 1.25, 1.375, 1.5, 1.625, 1.75, 1.875, 2]);
    const qhd = { name: "Q", modes: [{ width: 2560, height: 1440, refresh_rate: 60000 }], current_mode: 0 };
    assert.deepEqual(rounded(model.scalePresetValues(qhd, undefined, "niri")).filter(s => s >= 1 && s <= 1.34), [1, 1.067, 1.1, 1.15, 1.2, 1.25, 1.3, 1.333]);
    assert.deepEqual([1.1, 1.07, 1.26].map(s => model.snapScaleToMode(qhd, undefined, "niri", s)).concat(model.snapScaleToMode(qhd, undefined, "hyprland", 1.1)), [1.1, 1.066667, 1.25, 1.066667]);
    const fullHd = model.scalePresetValues(hd, "1920x1080@60.000", "hyprland");
    assert.equal(fullHd.includes(1.75), false);
    assert.deepEqual(fullHd.filter(s => Math.abs(1920 / s - Math.round(1920 / s)) > 0.01 || Math.abs(1080 / s - Math.round(1080 / s)) > 0.01), []);
    assert.deepEqual(model.scalePresetValues({ name: "Z", modes: [] }, undefined, "niri"), [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3]);
    assert.deepEqual([1.75, 1.3, 0.3, 9, "abc"].map(s => model.snapScaleToMode(hd, "1920x1080@60.000", "hyprland", s)), [1.666667, 1.333333, 0.3, null, null]);
    assert.equal(model.snapScaleToMode({ name: "Z", modes: [] }, undefined, "niri", 1.7), 1.7);
    assert.equal(model.modeForScalePresets(live["DP-1"], "1920x1080@60.000").id, 2);
    assert.equal(model.modeForScalePresets(live["DP-1"], "9x9@1.000").id, 1);
    assert.equal(model.modeForScalePresets({ name: "Z", modes: [] }, undefined), null);
});

const gaming = modeSamples.niri.gaming;
const tolerance = 1000;

test("mode strings parse and format with three decimals, refresh_rate wins over refresh", () => {
    assert.deepEqual(model.parseModeString("2560x1440@59.940"), { width: 2560, height: 1440, refresh: 59940 });
    assert.deepEqual(model.parseModeString("2560x1440@60"), { width: 2560, height: 1440, refresh: 60000 });
    assert.deepEqual(["1920x1080", null].map(s => model.parseModeString(s)), [null, null]);
    assert.equal(model.formatModeString({ width: 2560, height: 1440, refresh_rate: 143998 }), "2560x1440@143.998");
    assert.equal(model.formatModeString({ id: 1, width: 3840, height: 2160, refresh: 59997 }), "3840x2160@59.997");
    assert.equal(model.formatModeString({ width: 1920, height: 1080, refresh_rate: 60000, refresh: 48000 }), "1920x1080@60.000");
    assert.equal(model.formatModeString(null), "");
    assert.equal(model.modeRefresh({ width: 1920, height: 1080, refresh_rate: 0, refresh: 48000 }), 0);
});

test("findModeByString: exact string first, then same resolution within the refresh tolerance", () => {
    assert.deepEqual(model.findModeByString(gaming.modes, "2560x1440@144.000", tolerance), gaming.modes[0]);
    assert.deepEqual(model.findModeByString(gaming.modes, "2560x1440@59.940", tolerance), gaming.modes[2]);
    assert.deepEqual(model.findModeByString(gaming.modes, "2560x1440@60", tolerance), gaming.modes[2]);
    assert.equal(model.findModeByString(gaming.modes, "2560x1440@61.500", tolerance), null);
    assert.equal(model.findModeByString(gaming.modes, "1920x1080@120", tolerance), null);
    assert.equal(model.findModeByString([], "1920x1080@60.000", tolerance), null);
    assert.equal(model.findModeByString(modeSamples.wlr.gaming.modes, "2560x1440@59.940", tolerance).id, 2);
});

test("battery refresh mode: same resolution closest to 60 Hz, none for single-rate, vrr, far or disabled wlr outputs", () => {
    const niri = (output, target = 60000, tol = tolerance) => model.batteryRefreshMode(output, model.niriCurrentMode(output), "niri", target, tol);
    const wlrPick = output => model.batteryRefreshMode(output, output.currentMode, "wlr", 60000, tolerance);
    assert.deepEqual(niri(modeSamples.niri.gaming), { width: 2560, height: 1440, refresh_rate: 60000 });
    assert.deepEqual(niri(modeSamples.niri.nearSixty), { width: 1920, height: 1080, refresh_rate: 60000 });
    assert.deepEqual(niri(modeSamples.niri.atSixty), { width: 2560, height: 1440, refresh_rate: 60000 });
    assert.equal(niri(modeSamples.niri.single), null);
    assert.equal(niri(modeSamples.niri.vrr), null);
    assert.equal(niri(modeSamples.niri.far), null);
    assert.equal(niri(modeSamples.niri.noCurrent), null);
    assert.equal(wlrPick(modeSamples.wlr.gaming).id, 2);
    assert.equal(wlrPick(modeSamples.wlr.nearSixty).id, 11);
    assert.equal(wlrPick(modeSamples.wlr.disabled), null);
    assert.equal(model.batteryRefreshMode(modeSamples.wlr.disabled, modeSamples.wlr.disabled.currentMode, "niri", 60000, tolerance).id, 41);
    assert.equal(model.batteryRefreshMode(null, gaming.modes[0], "niri", 60000, tolerance), null);
    assert.deepEqual(niri(modeSamples.niri.gaming, 120000), gaming.modes[1]);
    assert.deepEqual(niri(modeSamples.niri.far, 60000, 30000), modeSamples.niri.far.modes[1]);
});

test("modeAlreadyCurrent tolerates the refresh tolerance, restoreModeValue keeps wlr id 0 and formats niri strings", () => {
    assert.equal(model.modeAlreadyCurrent(modeSamples.niri.nearSixty.modes[1], modeSamples.niri.nearSixty.modes[2], tolerance), true);
    assert.equal(model.modeAlreadyCurrent(gaming.modes[1], gaming.modes[2], tolerance), false);
    assert.equal(model.modeAlreadyCurrent(gaming.modes[2], gaming.modes[3], tolerance), false);
    assert.equal(model.modeAlreadyCurrent(null, gaming.modes[0], tolerance), true);
    assert.equal(model.modeAlreadyCurrent(modeSamples.wlr.nearSixty.modes[1], { width: 1920, height: 1080, refresh_rate: 61000 }, tolerance), true);
    assert.equal(model.modeAlreadyCurrent(modeSamples.wlr.nearSixty.modes[1], { width: 1920, height: 1080, refresh_rate: 61001 }, tolerance), false);
    assert.equal(model.restoreModeValue(modeSamples.wlr.gaming.modes[0], "wlr"), 0);
    assert.equal(model.restoreModeValue({ width: 1920, height: 1080, refresh: 60000 }, "wlr"), null);
    assert.equal(model.restoreModeValue(gaming.modes[0], "niri"), "2560x1440@144.000");
    assert.equal(model.restoreModeValue(null, "wlr"), null);
    assert.deepEqual([{}, { vrr_enabled: "true" }, { adaptiveSync: true }, { adaptiveSync: 1 }, { vrr_enabled: true, adaptiveSync: 0 }].map(o => model.outputVrrEnabled(o)), [false, false, false, true, true]);
    assert.equal(model.niriCurrentMode({ current_mode: 0 }), null);
});

test("mango rule writer carries hdr/icc/disable from existing rules, keeps fractional refresh, writes snake_case", () => {
    const outputs = {
        "DP-1": { configured_mode: "2560x1440@59.951", logical: { x: 0, y: 0, scale: 1, transform: "Normal" }, vrr_enabled: true, enabled: true },
        "HDMI-A-1": { modes: [{ width: 1920, height: 1080, refresh_rate: 60000 }], current_mode: 0, logical: { x: 2560, y: 0, scale: 1, transform: "90" }, enabled: false }
    };
    const existing = [
        "monitor_rule=name:^DP-1$,width:2560,height:1440,refresh:60,x:0,y:0,scale:1,rr:0,vrr:0,icc:/p.icc,disable:1",
        "monitor_rule=name:DP-1,hdr:1,icc:/ignored.icc",
        "monitor_rule=name:^HDMI-A-1$,primary:1"
    ].join("\n");
    assert.deepEqual(model.mangoMonitorRuleLines(outputs, existing), [
        "monitor_rule=name:^DP-1$,width:2560,height:1440,refresh:59.951,x:0,y:0,scale:1,rr:0,vrr:1,icc:/p.icc,hdr:1",
        "monitor_rule=name:^HDMI-A-1$,width:1920,height:1080,refresh:60,x:2560,y:0,scale:1,rr:1,vrr:0,primary:1,disable:1"
    ]);
});

test("hyprland hardwareDetails gate vrr and color modes like Hyprland does, and gate nothing when absent", () => {
    const edp = model.hyprlandHardware({ hardwareDetails: { backend: "drm", hdr: false, chroma: true, bt2020: false, vrrCapable: true } });
    const hdrPanel = model.hyprlandHardware({ hardwareDetails: { hdr: true, chroma: false, bt2020: true, vrrCapable: false } });
    assert.equal(model.hyprlandHardware({ name: "eDP-1" }), null);
    const allowed = caps => ["auto", "wide", "edid", "hdr", "hdredid", "dcip3"].filter(cm => model.hyprlandCmAllowed(cm, caps));
    const matrix = [
        [model.hyprlandCaps(null, {}), ["auto", "wide", "edid", "hdr", "hdredid", "dcip3"], undefined],
        [model.hyprlandCaps(edp, {}), ["auto", "edid", "dcip3"], true],
        [model.hyprlandCaps(edp, { supportsWideColor: 1, supportsHdr: true }), ["auto", "wide", "edid", "hdr", "hdredid", "dcip3"], true],
        [model.hyprlandCaps(hdrPanel, {}), ["auto", "wide", "hdr", "hdredid", "dcip3"], false],
        [model.hyprlandCaps(hdrPanel, { supportsWideColor: false }), ["auto", "dcip3"], false]
    ];
    assert.deepEqual(matrix.map(([caps]) => [allowed(caps), caps?.vrr]), matrix.map(([, cms, vrr]) => [cms, vrr]));
    const wlr = model.outputsFromWlr([{ name: "eDP-1", modes: [] }], { "eDP-1": { x: 0, y: 0, scale: 1.25, hardware: edp } });
    assert.deepEqual(plain(wlr["eDP-1"].hardware), plain(edp));
});

const y900 = {
    name: "DSI-1",
    make: "Unknown",
    model: "Unknown",
    serial: "Unknown",
    modes: [120, 144, 90, 60, 30].map(rate => ({ width: 3840, height: 2560, refresh_rate: rate * 1000 })),
    current_mode: 0,
    logical: { scale: 2.5, transform: "Normal" }
};

test("the Y900 label is presentation-only and requires the internal panel", () => {
    const original = clone(y900);
    const match = (overrides = {}, mm = [275, 183], board = "lenovo-tb522fu", compositor = "niri") =>
        model.isY900Panel(board, compositor, { ...y900, ...overrides }, mm);
    assert.equal(match(), true);
    assert.equal(match({ physicalWidth: 275, physicalHeight: 183 }, null), true);
    assert.equal(match({ name: "DP-1" }), false);
    assert.equal(match({ modes: [] }), false);
    assert.equal(match({}, [275, 182]), false);
    assert.equal(match({}, null), false);
    assert.equal(match({}, [275, 183], "another-device"), false);
    assert.equal(match({}, [275, 183], "lenovo-tb522fu", "hyprland"), false);
    assert.equal(model.y900Label(y900, "Unknown Unknown Unknown"), "Lenovo Y900 13 · DSI-1");
    const real = { ...y900, make: "Lenovo Group Limited", model: "Y900 13", serial: "" };
    assert.equal(model.y900Label(real, "Lenovo Group Limited Y900 13 Unknown"), "Lenovo Group Limited Y900 13 · DSI-1");
    assert.equal(model.y900Label({ ...real, serial: "present" }, "original"), "original");
    assert.equal(model.profileIdentifier(y900, y900.name, "model", "niri"), "Unknown Unknown Unknown");
    assert.deepEqual(y900, original);
});

test("Y900 logical desktop choices use only valid native-mode scales, including portrait", () => {
    const before = clone(y900);
    const options = model.y900LogicalSizes(y900, null, "Normal");
    assert.deepEqual(options.map(o => o.width), [3840, 3600, 3072, 2880, 2400, 2304, 1920, 1800, 1536, 1440, 1200, 1152, 960]);
    assert.equal(options.find(o => o.width === 1536).scale, 2.5);
    const rotated = model.y900LogicalSizes(y900, null, "90");
    for (const [i, o] of options.entries()) {
        assert.equal(o.width * 2, o.height * 3);
        assert.equal(o.scale, model.snapScaleToMode(y900, null, "niri", o.scale));
        assert.equal(rotated[i].height, o.width);
        assert.equal(rotated[i].width, o.height);
        assert.equal(rotated[i].scale, o.scale);
    }
    assert.deepEqual(model.y900LogicalSizes({ ...y900, modes: [] }, null, "Normal"), []);
    assert.deepEqual(y900, before);
});

test("Y900 scale labels match logical sizes across all panel orientations", () => {
    for (const transform of ["Normal", "90", "180", "270", "Flipped", "Flipped90", "Flipped180", "Flipped270"]) {
        const rotated = model.isRotated(transform);
        const options = model.y900LogicalSizes(y900, null, transform);
        assert.equal(options.length, 13);
        for (const { width, height, scale } of options)
            assert.ok(model.formatScaleOption(y900, null, scale, rotated).endsWith(" · " + width + "x" + height));
    }
    assert.equal(model.formatScaleOption(y900, null, 2.5), "2.5x · 1536x1024");
});

function panelHead(scanout = 120000) {
    const modes = y900.modes.map(({ width, height, refresh_rate }, id) => ({ width, height, refresh: refresh_rate, id }));
    return { name: y900.name, modes, currentMode: modes.find(m => m.refresh === scanout), scale: 2.5, adaptiveSyncSupported: false };
}

function dfps(head, policy, extra = {}) {
    return model.y900DfpsState("lenovo-tb522fu", "niri", head, {
        ...y900, physical_size: [275, 183], y900_dfps: policy, ...extra
    });
}

function serviceFunctions(service, names, bindings) {
    const source = readFileSync(new URL("../Services/" + service + ".qml", import.meta.url), "utf8");
    const functions = names.map(name => source.match(new RegExp("^    function " + name + "\\([^]*?^    \\}", "m"))[0]);
    const env = vm.createContext({ OutputModel: model, ...bindings });
    vm.runInContext(functions.join("\n"), env);
    return env;
}

test("DFPS requires explicit capability and a matching enabled panel with both rates and a known manual mode", () => {
    const head = panelHead();
    const policy = { enabled: false, manual_millihz: 90000 };
    for (const bad of [undefined, null, {}, { ...policy, enabled: 1 }, { ...policy, fault: 1 }, { ...policy, pending: "yes" },
        { ...policy, manual_millihz: "90000" }, { ...policy, manual_millihz: 90001 }])
        assert.equal(dfps(head, bad), null);
    assert.equal(dfps(head, policy, { name: "DP-1" }), null);
    assert.equal(dfps(head, policy, { physical_size: [183, 275] }), null);
    assert.equal(dfps({ ...head, enabled: false }, policy), null);
    for (const missing of [60, 90, 120])
        assert.equal(dfps({ ...head, modes: head.modes.filter(m => m.refresh !== missing * 1000) }, policy), null);
    assert.deepEqual(dfps(head, policy), { enabled: false, manualIndex: 2, fault: false });
});

test("startup holds only an unresolved Y900 snapshot regardless of WLR or IPC arrival order", () => {
    const board = "lenovo-tb522fu";
    const head = panelHead(60000);
    const report = { ...y900, physical_size: [275, 183], y900_dfps: { enabled: true, manual_millihz: 144000 } };
    const waiting = (marker, wlr, ipc) => model.y900AwaitingSnapshot(marker, "niri", wlr, ipc);
    assert.equal(waiting(null, head, null), true);
    assert.equal(waiting(board, head, null), true);
    assert.equal(waiting(null, head, report), true);
    assert.equal(waiting(board, null, report), true);
    assert.equal(waiting(board, head, report), false);
    assert.equal(waiting(board, { ...head, modes: [] }, report), true);
    assert.equal(waiting(board, { ...head, modes: head.modes.filter(m => m.refresh !== 144000) }, report), true);
    assert.equal(waiting(board, head, { ...report, y900_dfps: { enabled: true } }), true);
    assert.equal(waiting(board, head, { ...report, physical_size: null }), true);
    assert.equal(waiting(board, head, y900), false);
    assert.equal(waiting(null, head, y900), false);
    assert.equal(waiting("", head, null), false);
    assert.equal(waiting(board, { ...head, name: "DP-1" }, null), false);
    assert.equal(waiting(board, { ...head, enabled: false }, null), false);
});

test("re-enabled WLR panel waits for niri to leave the disabled state before saving scanout", () => {
    const board = "lenovo-tb522fu";
    const head = panelHead(60000);
    const disabled = { ...y900, current_mode: null, physical_size: [275, 183] };
    const waiting = (wlr, ipc) => model.y900AwaitingSnapshot(board, "niri", wlr, ipc);
    assert.equal(waiting({ ...head, enabled: false }, disabled), false);
    assert.equal(waiting(head, disabled), true);
    assert.equal(waiting(head, { ...disabled, physical_size: null }), true);
    assert.equal(waiting(head, { ...disabled, current_mode: 0 }), false);
    const active = { ...disabled, current_mode: 3, y900_dfps: { enabled: true, manual_millihz: 90000 } };
    assert.equal(waiting(head, active), false);
    assert.equal(waiting({ ...head, name: "DP-1" }, disabled), false);
});

test("disabled panel profile uses the advertised saved mode without changing other outputs", () => {
    const panel = { ...y900, enabled: false, current_mode: -1, configured_mode: "3840x2560@90.000" };
    const saved = { "DSI-1": { disabled: true, vrrOnDemand: true } };
    const profile = (output, managed) => model.outputNeutralConfig(output.name, output, saved, {}, "name", "niri", managed);
    const cfg = profile(panel, true);
    assert.equal(cfg.mode, panel.configured_mode);
    assert.ok(cfg.disabled && cfg.niri.vrrOnDemand);
    assert.equal(profile({ ...panel, configured_mode: "3840x2560@91.000" }, true).mode, null);
    assert.equal(profile({ ...panel, enabled: true, current_mode: 0 }, true).mode, "3840x2560@120.000");
    assert.equal(profile({ ...panel, name: "DP-1" }, false).mode, null);
    assert.equal(profile(panel, false).mode, null);
});

test("a late IPC snapshot repairs rollback once and a same-rate profile must match the DFPS switch", () => {
    const head = panelHead(60000);
    const raw = model.outputsFromWlr([head], {});
    const original = clone(raw["DSI-1"]);
    original.modes.reverse();
    const live = model.outputsFromWlr([head], {}, dfps(head, { enabled: true, manual_millihz: 144000 }));
    model.y900ResolveOriginal(original, live["DSI-1"]);
    model.y900ResolveOriginal(original, { ...live["DSI-1"], current_mode: 3, vrr_enabled: false });
    assert.equal(model.niriCurrentMode(original).refresh_rate, 144000);
    assert.equal(original.vrr_enabled, true);
    const cfg = model.outputNeutralConfig(y900.name, live[y900.name], {}, {}, "name", "niri");
    const matches = outputs => model.configEntryMatchesLiveLayout({ outputs: { [y900.name]: cfg } }, outputs, "name", "niri");
    assert.equal(matches(live), true);
    cfg.vrr = false;
    assert.equal(matches(live), false);
    cfg.vrr = true;
    cfg.niri.vrrOnDemand = true;
    assert.equal(matches(live), false);
    live[y900.name].vrr_enabled = false;
    assert.equal(matches(live), true);
    cfg.mode = "3840x2560@60.000";
    cfg.vrr = true;
    assert.equal(matches(raw), true);
});

test("hotplug waits for matching connector names in either order, including disabled heads", () => {
    const panel = panelHead();
    const dp = { name: "DP-1", enabled: true };
    const internal = { [panel.name]: y900 };
    const docked = { ...internal, [dp.name]: {} };
    assert.equal(model.y900Topology([panel], internal), "single");
    assert.equal(model.y900Topology([dp, panel], internal), "waiting");
    assert.equal(model.y900Topology([panel], docked), "waiting");
    assert.equal(model.y900Topology([dp, panel], docked), "multiple");
    assert.equal(model.y900Topology([panel, { ...dp, name: "DP-2" }], docked), "waiting");
    assert.equal(model.y900Topology([panel, { ...dp, enabled: false }], docked), "single");
    const live = { [panel.name]: panel, [dp.name]: { ...dp, enabled: false } };
    const enabling = disabled => model.y900EnablingExternal({ [panel.name]: panel, dock: dp }, live,
        (key, output) => output.name, (output, key) => key === "dock" ? { disabled } : {});
    assert.equal(enabling(true), false);
    assert.equal(enabling(false), true);
    assert.equal(enabling(undefined), true);
});

test("multiple active outputs protect the accepted rate and switch while allowing layout edits", () => {
    const policy = { manual_millihz: 90000, enabled: true };
    const panel = { ...y900, current_mode: 2, vrr_enabled: true };
    assert.deepEqual(model.y900Request(panel, {}, policy), { manual: 90000, enabled: true });
    for (const request of [
        model.y900Request({ ...panel, current_mode: 0 }, {}, policy),
        model.y900Request({ ...panel, vrr_enabled: false }, {}, policy),
        model.y900Request(panel, { vrrOnDemand: true }, policy)
    ]) {
        assert.deepEqual(request, { invalid: true, multiple: true });
        assert.deepEqual(runPanelRequest(request, []), { results: [false], commands: 0, reads: 0 });
    }
    assert.deepEqual(model.y900Request(panel, { vrrOnDemand: true }, { ...policy, enabled: false }),
        { manual: 90000, enabled: false });
    const commands = [];
    const niri = serviceFunctions("NiriService", ["applyOutputConfig"], {
        CompositorService: { isNiri: true }, log: { info() {} }, fetchOutputs() {},
        Proc: { runCommand(name, args, done) { commands.push(args[2]); done("", 0); } }
    });
    const config = { mode: "3840x2560@90.000", vrr: true, scale: 2, position: { x: 0, y: 0 } };
    context.applyY900Commands(config, true, () => true,
        (value, done) => niri.applyOutputConfig(panel.name, value, done), ok => assert.equal(ok, true), true);
    niri.applyOutputConfig("DP-1", { mode: "1920x1080@60.000", vrrOnDemand: true });
    assert.equal(commands.length, 2);
    assert.match(commands[0], /DSI-1.*position set 0 0.*scale 2/);
    assert.doesNotMatch(commands[0], / mode | vrr /);
    assert.match(commands[1], /DP-1.*mode 1920x1080@60.000.*vrr --on-demand on/);
    assert.equal(config.vrr, true);
});

test("stale Y900 write callbacks stay invalid after unplug and replug, other outputs keep legacy behavior", () => {
    let revision = 0;
    const current = context.y900WriteGuard(true, () => revision);
    const ordinary = context.y900WriteGuard(false, () => revision);
    assert.equal(current(), true);
    revision++;
    assert.equal(current(), false);
    revision++;
    assert.equal(current(), false);
    assert.equal(ordinary(), true);
    assert.equal(context.y900WriteGuard(true, () => revision)(), true);
    const both = JSON.stringify({ "DSI-1": y900, "DP-1": {} });
    assert.equal(model.y900Snapshot(both, "DSI-1"), null);
    assert.deepEqual(model.y900Snapshot(both, model.outputSetFingerprint(["DP-1", "DSI-1"])), y900);
    assert.equal(model.y900Snapshot("not JSON", "DSI-1"), null);
});

test("a pending panel write expires on edits, Discard, name format changes or unplug", () => {
    const state = { pendingChanges: { "DSI-1": { vrr: true } }, pendingNiriChanges: {} };
    const settings = { displayNameMode: "model" };
    let connected = true;
    for (const mutate of [
        () => { state.pendingChanges = { "DSI-1": { mode: "3840x2560@30.000" } }; },
        () => { state.pendingNiriChanges = { "DSI-1": { vrrOnDemand: true } }; },
        () => { state.pendingChanges = {}; state.pendingNiriChanges = {}; },
        () => { settings.displayNameMode = "system"; },
        () => { connected = false; }
    ]) {
        const valid = context.y900EditGuard(() => connected, state, settings);
        assert.equal(valid(), true);
        mutate();
        assert.equal(valid(), false);
    }
});

test("reload needs both acknowledgements and cannot finish twice after timeout or unplug", () => {
    for (const sequence of ["signal ok", "ok signal", "signal error", "ok timeout", "signal timeout", "ok unplug signal"]) {
        let connected = true, stops = 0;
        const results = [];
        const events = { unplug: () => { connected = false; } };
        context.y900Reload({
            current: () => connected,
            watch: (signal, timeout) => Object.assign(events, { signal, timeout }),
            reload: done => Object.assign(events, { ok: () => done(true), error: () => done(false) }),
            stop: () => stops++,
            done: ok => results.push(ok)
        });
        for (const event of sequence.split(" ")) {
            assert.equal(results.length, 0);
            events[event]();
        }
        assert.deepEqual(results, [sequence === "ok signal" || sequence === "signal ok"]);
        events.signal();
        events.timeout();
        events.ok();
        assert.equal(results.length, 1);
        assert.equal(stops, 1);
    }
});

function runPanelRequest(request, reports, { preview = true, invalidate = false, commandOk = true } = {}) {
    const results = [];
    let commands = 0, reads = 0, expired, valid = true;
    context.verifyY900(request, {
        current: () => valid,
        timeout: fn => { expired = fn; },
        apply: preview ? done => { commands++; done(commandOk); } : null,
        read: done => {
            const report = reports[Math.min(reads++, reports.length - 1)];
            if (invalidate)
                valid = false;
            if (report === "timeout")
                expired();
            done(report);
        },
        defer: fn => fn(),
        done: ok => results.push(ok)
    });
    expired?.();
    return { results, commands, reads };
}

test("revert checks the live preview before restoring and waits for the original fixed scanout", () => {
    const preview = { request: { enabled: true, manual: 90000 }, current: () => true };
    const restore = { request: { enabled: false, manual: 90000 }, current: () => true };
    const live = { ...y900, y900_dfps: { enabled: true, manual_millihz: 90000, fault: false } };
    const fixed = { ...y900, current_mode: 2, y900_dfps: { ...live.y900_dfps, enabled: false } };
    const fault = { ...live, y900_dfps: { ...live.y900_dfps, fault: true } };
    for (const [reports, expected, writes] of [
        [[live, fixed], true, 1],
        [[live, live, fixed], true, 1],
        [[fault], false, 0],
        [[null], false, 0],
        [["timeout"], false, 0],
        [[fixed], false, 0],
        [[live, fault], false, 1],
        [[live, "timeout"], false, 1],
        [[live, live], false, 1]
    ]) {
        let commands = 0, index = 0;
        const results = [];
        context.y900Revert(preview, restore, (tx, apply, done) => {
            let expire;
            context.verifyY900(tx.request, {
                current: tx.current,
                timeout: fn => { expire = fn; },
                apply: apply ? ack => { commands++; ack(true); } : null,
                read: receive => {
                    const report = reports[Math.min(index++, reports.length - 1)];
                    if (report === "timeout")
                        expire();
                    receive(report);
                },
                defer: fn => fn(),
                done
            });
        }, ok => results.push(ok));
        assert.equal(commands, writes);
        assert.deepEqual(results, [expected]);
    }
});

test("revert keeps the preview's edit and hotplug guards through the restore command", () => {
    let valid = true;
    const preview = { request: { enabled: false }, current: () => valid, protect: true };
    const restore = { request: { enabled: true }, current: () => true, protect: false };
    const results = [];
    context.y900Revert(preview, restore, (tx, apply, done) => {
        if (!apply)
            return done(true);
        assert.equal(tx.previousEnabled, false);
        assert.equal(tx.protect, true);
        valid = false;
        done(tx.current());
    }, ok => results.push(ok));
    context.y900Revert(preview, restore, assert.fail, ok => results.push(ok));
    assert.deepEqual(results, [false, false]);
});

test("only a healthy accepted rate and switch allow persistence, with fresh readback at confirmation", () => {
    const desired = { ...y900, current_mode: 2, vrr_enabled: true };
    const request = model.y900Request(desired, {});
    const policy = { enabled: true, manual_millihz: 90000, fault: false };
    const report = { ...y900, current_mode: 3, y900_dfps: policy };
    assert.deepEqual(request, { enabled: true, manual: 90000 });
    const stale = { ...report, y900_dfps: { ...policy, manual_millihz: 144000 } };
    assert.deepEqual(runPanelRequest(request, [stale, report]), { results: [true], commands: 1, reads: 2 });
    assert.deepEqual(runPanelRequest(request, [report], { preview: false }), { results: [true], commands: 0, reads: 1 });
    const fault = { ...report, y900_dfps: { ...policy, fault: true } };
    assert.deepEqual(runPanelRequest(request, [fault], { preview: false }), { results: [false], commands: 0, reads: 1 });
    assert.deepEqual(runPanelRequest(request, [report], { invalidate: true }).results, [false]);
    assert.deepEqual(runPanelRequest(request, [report], { commandOk: false }), { results: [false], commands: 1, reads: 0 });
    assert.deepEqual(runPanelRequest(request, [stale]), { results: [false], commands: 1, reads: 6 });
    assert.deepEqual(runPanelRequest(request, [{ ...report, current_mode: 2 }]), { results: [false], commands: 1, reads: 6 });
    for (const bad of [null, y900, { ...report, name: "DP-1" }, fault, "timeout"])
        assert.deepEqual(runPanelRequest(request, [bad]), { results: [false], commands: 1, reads: 1 });
});

test("Off waits for the fixed scanout and never reissues a modeset while waiting", () => {
    const desired = { ...y900, current_mode: 4, vrr_enabled: false };
    const request = model.y900Request(desired, {});
    const report = { ...desired, y900_dfps: { enabled: false, manual_millihz: 30000, fault: false } };
    const switching = { ...report, current_mode: 0 };
    assert.deepEqual(runPanelRequest(request, [switching, switching, report]), { results: [true], commands: 1, reads: 3 });
    assert.deepEqual(runPanelRequest(request, [switching]), { results: [false], commands: 1, reads: 6 });
    assert.deepEqual(runPanelRequest(request, ["timeout", report]), { results: [false], commands: 1, reads: 1 });
    const invalid = model.y900Request({ ...desired, configured_mode: "3840x2560@90.000" }, {});
    assert.deepEqual(runPanelRequest(invalid, [report]), { results: [false], commands: 0, reads: 0 });
    assert.equal(model.y900Request(desired, { disabled: true }), null);
});

test("an accepted preflight alone cannot authorize a profile write", () => {
    const policy = { enabled: true, manual_millihz: 90000, fault: false };
    const request = { enabled: true, manual: 90000 };
    const confirmed = { ...y900, current_mode: 0, y900_dfps: policy };
    const staged = { ...confirmed, y900_dfps: { ...policy, pending: true } };
    const failed = { ...confirmed, y900_dfps: { ...policy, fault: true } };
    assert.deepEqual(runPanelRequest(request, [staged]), { results: [false], commands: 1, reads: 6 });
    assert.deepEqual(runPanelRequest(request, [staged, failed]), { results: [false], commands: 1, reads: 2 });
    assert.deepEqual(runPanelRequest(request, [staged, confirmed]), { results: [true], commands: 1, reads: 2 });
    assert.deepEqual(runPanelRequest(request, [staged], { preview: false }).results, [false]);
});

test("niri enters DFPS before changing the fallback and changes the mode before Off", () => {
    const commands = [];
    const niri = serviceFunctions("NiriService", ["applyOutputConfig"], {
        CompositorService: { isNiri: true }, log: { info() {} }, fetchOutputs() {},
        Proc: { runCommand(name, args, done) { commands.push(args[2]); done("", 0); } }
    });
    function run(enabled, vrr, disconnect = false) {
        commands.length = 0;
        const result = [];
        const config = { mode: "3840x2560@120.000", vrr };
        context.applyY900Commands(config, enabled, () => !disconnect || !commands.length,
            (cmd, done) => niri.applyOutputConfig("DSI-1", cmd, done), ok => result.push(ok));
        assert.deepEqual(result, [!disconnect]);
        assert.deepEqual(config, { mode: "3840x2560@120.000", vrr });
    }
    run(false, true);
    assert.equal(commands.length, 2);
    assert.match(commands[0], /vrr on/);
    assert.match(commands[1], /mode 3840x2560@120\.000/);
    assert.doesNotMatch(commands[1], /vrr/);
    run(true, false);
    assert.equal(commands.length, 1);
    assert.match(commands[0], /mode 3840x2560@120\.000 .* vrr off/);
    run(false, true, true);
    assert.equal(commands.length, 1);
    assert.doesNotMatch(commands[0], / mode /);
});

test("automatic scanout leaves profile identity, snapshots and the real niri KDL writer on the manual rate", () => {
    const niri = serviceFunctions("NiriService", ["buildOutputsConfig", "getOutputIdentifier", "outputSettingsFor", "niriHdrMode"], {
        SettingsData: { displayNameMode: "name" }, generateHotCornersBlock: () => "", generateLayoutBlock: () => ""
    });
    const external = { ...panelHead(), name: "DP-1", adaptiveSyncSupported: true, adaptiveSync: 1 };
    for (const manual of [30000, 60000, 90000, 120000, 144000]) {
        let snapshot;
        for (const rate of [120000, 60000, 120000]) {
            const head = panelHead(rate);
            const policy = dfps(head, { enabled: true, manual_millihz: manual, fault: rate === 60000 });
            assert.equal(policy.fault, rate === 60000);
            const outputs = model.outputsFromWlr([head, external], {}, policy);
            assert.deepEqual(outputs["DP-1"], model.outputsFromWlr([external], {})["DP-1"]);
            const panel = outputs[y900.name];
            assert.equal(panel.vrr_supported, false);
            assert.equal(head.currentMode.refresh, rate);
            if (snapshot)
                assert.deepEqual(outputs, snapshot);
            snapshot = clone(outputs);
            const profile = model.outputNeutralConfig(y900.name, panel, {}, {}, "name", "niri");
            assert.equal(profile.mode, "3840x2560@" + (manual / 1000).toFixed(3));
            assert.equal(profile.vrr, true);
            const restored = model.outputsDataFromConfigEntry({ outputs: { [y900.name]: profile } }, outputs, "name", "niri");
            for (const state of [{ [y900.name]: panel }, restored]) {
                const kdl = niri.buildOutputsConfig(state, {});
                assert.ok(kdl.includes('mode "' + profile.mode + '"'));
                assert.match(kdl, /variable-refresh-rate\n/);
                state[y900.name].vrr_enabled = false;
                const fixed = niri.buildOutputsConfig(state, {});
                assert.ok(fixed.includes('mode "' + profile.mode + '"'));
                assert.doesNotMatch(fixed, /variable-refresh-rate/);
            }
        }
    }
});

test("pending manual mode replaces the projected rate without changing the rollback snapshot", () => {
    const head = panelHead(60000);
    const outputs = model.outputsFromWlr([head], {}, dfps(head, { enabled: true, manual_millihz: 144000 }));
    const pending = clone(outputs[y900.name]);
    pending.configured_mode = "3840x2560@144.000";
    model.applyPendingMode(pending, "3840x2560@30.000");
    assert.equal(pending.configured_mode, "3840x2560@30.000");
    assert.equal(model.niriCurrentMode(pending).refresh_rate, 30000);
    assert.equal(model.niriCurrentMode(outputs[y900.name]).refresh_rate, 144000);
});

test("niri refresh without a WLR event retains a hardware fault after Off and accepts a new fixed mode", () => {
    const head = panelHead(60000);
    const policy = { enabled: true, fault: true, manual_millihz: 144000 };
    const applied = [];
    const niri = serviceFunctions("NiriService", ["fetchOutputs", "applyOutputConfig"], {
        CompositorService: { isNiri: true }, windows: [], updateDisplayScales() {}, log: { info() {} },
        Proc: {
            runCommand(name, args, done) {
                if (name === "niri-fetch-outputs") {
                    assert.deepEqual(plain(args), ["niri", "msg", "-j", "outputs"]);
                    const report = { ...y900, current_mode: 3, physical_size: [275, 183], y900_dfps: policy };
                    done(JSON.stringify({ "DSI-1": report }), 0);
                    return;
                }
                applied.push(args[2]);
                done("", 0);
            }
        }
    });
    function state() {
        const report = niri.outputs["DSI-1"];
        const value = dfps(head, report.y900_dfps, report);
        const panel = model.outputsFromWlr([head], {}, value)["DSI-1"];
        return [panel.vrr_enabled, value.fault, model.niriCurrentMode(panel).refresh_rate];
    }
    niri.fetchOutputs();
    assert.deepEqual(state(), [true, true, 144000]);
    policy.enabled = false;
    niri.applyOutputConfig("DSI-1", { vrr: false });
    assert.deepEqual(state(), [false, true, 144000]);
    policy.manual_millihz = 90000;
    niri.applyOutputConfig("DSI-1", { mode: "3840x2560@90.000", vrr: false });
    assert.match(applied[1], /mode 3840x2560@90\.000 .* vrr off/);
    assert.deepEqual(state(), [false, true, 90000]);
    policy.fault = false;
    niri.fetchOutputs();
    assert.deepEqual(state(), [false, false, 90000]);
});

test("visible Y900 cards share one bus watch and drop late replies, stale signals and closed-socket IDs", () => {
    const replies = [];
    const removed = [];
    const iface = "org.gnome.Mutter.DisplayConfig";
    const bus = {
        isConnected: true,
        dbusSubscribe(...args) {
            const reply = args.pop();
            assert.deepEqual(args, ["session", iface, "/org/gnome/Mutter/DisplayConfig", iface, "MonitorsChanged"]);
            replies.push(subscriptionId => reply({ result: { subscriptionId } }));
        },
        dbusUnsubscribe(id) { removed.push(id); }
    };
    let refreshes = 0;
    const watch = context.y900MonitorWatch(bus, () => refreshes++);
    watch.update(true);
    watch.update(true);
    assert.equal(replies.length, 1);
    watch.update(false);
    watch.update(true);
    replies[1]("new");
    replies[0]("late");
    assert.deepEqual(removed, ["late"]);
    watch.onSignal("late");
    watch.onSignal("foreign");
    assert.equal(refreshes, 1);
    watch.onSignal("new");
    assert.equal(refreshes, 2);
    bus.isConnected = false;
    watch.update(true);
    bus.isConnected = true;
    watch.update(true);
    replies[2]("reconnected");
    watch.onSignal("new");
    assert.equal(refreshes, 3);
    watch.update(false);
    watch.onSignal("reconnected");
    assert.equal(refreshes, 3);
    assert.deepEqual(removed, ["late", "reconnected"]);
});

function renderReport(overrides = {}) {
    return { name: "DSI-1", y900_render: { half: false, available: true, pending: false, fault: false, ...overrides } };
}

function renderTransaction(half = true) {
    const tx = { live: true, commands: [], results: [], reads: 0 };
    context.changeY900Render(half, {
        current: () => tx.live,
        timeout(done) { tx.timeout = done; },
        read(deliver) { tx.reads++; tx.deliver = deliver; },
        issue(args, reply) { tx.commands.push(plain(args)); tx.reply = reply; },
        defer(retry) { tx.retry = retry; },
        done(ok) { tx.results.push(ok); }
    });
    return tx;
}

test("Y900 rendering ignores legacy IPC and rejects malformed, busy or mismatched preflight", () => {
    for (const report of [null, {name: "DSI-1"}, {...renderReport(), name: "DP-1"},
        renderReport({available: false}), renderReport({pending: true}), renderReport({fault: true}),
        ...["available", "pending", "fault", "half"].map(key => renderReport({[key]: 0}))]) {
        const tx = renderTransaction();
        tx.deliver(report);
        assert.deepEqual(tx.results, [false]);
        assert.equal(tx.commands.length, 0);
    }
    assert.equal(model.y900RenderState({name: "DSI-1"}), null);
    const already = renderTransaction();
    already.deliver(renderReport({half: true, available: false}));
    assert.deepEqual(already.results, [true]);
    assert.deepEqual(already.commands, []);
});

test("Y900 rendering sends one temporary command and waits for presented half size", () => {
    const tx = renderTransaction();
    tx.deliver(renderReport());
    tx.reply(true);
    for (const state of [{}, {half: true, pending: true}]) {
        tx.deliver(renderReport(state));
        assert.deepEqual(tx.results, []);
        tx.retry();
    }
    tx.deliver(renderReport({half: true, available: false}));
    tx.timeout();
    assert.deepEqual(tx.commands, [["niri", "msg", "output", "DSI-1", "render-resolution", "1920x1280"]]);
    assert.deepEqual(tx.results, [true]);
});

test("Y900 native restoration remains possible after losing eligibility or latching a fault", () => {
    const tx = renderTransaction(false);
    tx.deliver(renderReport({half: true, available: false, fault: true}));
    tx.reply(true);
    tx.deliver(renderReport({available: false, fault: true}));
    assert.deepEqual(tx.commands, [["niri", "msg", "output", "DSI-1", "render-resolution", "3840x2560"]]);
    assert.deepEqual(tx.results, [true]);
});

test("Y900 rendering rejects dropped capability, failed commands, faults and unresolved frames", () => {
    for (const cause of ["failed", "legacy", "fault", "pending", "hotplug"]) {
        const tx = renderTransaction();
        tx.deliver(renderReport());
        tx.reply(cause !== "failed");
        if (cause === "legacy")
            tx.deliver({name: "DSI-1"});
        if (cause === "fault")
            tx.deliver(renderReport({half: true, fault: true}));
        if (cause === "hotplug") {
            tx.live = false;
            tx.deliver(renderReport({half: true}));
        }
        if (cause === "pending") {
            for (let i = 0; i < 6; i++) {
                if (i)
                    tx.retry();
                tx.deliver(renderReport({pending: true}));
            }
            assert.equal(tx.reads, 7);
        }
        assert.deepEqual(tx.results, [false], cause);
        assert.equal(tx.commands.length, 1);
    }
});

test("Y900 rendering ignores callbacks arriving after expiry at every stage", () => {
    for (const stage of ["preflight", "command", "readback", "retry"]) {
        const tx = renderTransaction();
        if (stage !== "preflight")
            tx.deliver(renderReport());
        if (stage === "readback" || stage === "retry")
            tx.reply(true);
        if (stage === "retry")
            tx.deliver(renderReport({pending: true}));
        const reads = tx.reads;
        tx.timeout();
        tx.reply?.(true);
        tx.retry?.();
        tx.deliver(renderReport({half: stage !== "preflight"}));
        assert.equal(tx.reads, reads);
        assert.equal(tx.commands.length, stage === "preflight" ? 0 : 1);
        assert.deepEqual(tx.results, [false]);
    }
});

// Combine the model's acceptance rules with the service's own command
// and KDL builders. No command is executed.
function displayTransaction(enable) {
    const jobs = [];
    const saved = [];
    const results = [];
    const proc = { runCommand(name, argv, done) { jobs.push({ name, argv, done }); } };
    const settings = { displayNameMode: "name" };
    const policy = { enabled: enable, manual_millihz: 90000, fault: false, pending: false };
    const target = model.outputsFromWlr([panelHead()], {}, dfps(panelHead(), policy));
    const niri = serviceFunctions("NiriService", [
        "applyOutputConfig", "generateOutputsConfig", "buildOutputsConfig", "getOutputIdentifier",
        "outputSettingsFor", "niriHdrMode", "generateHotCornersBlock", "generateLayoutBlock"
    ], {
        SettingsData: settings, CompositorService: { isNiri: true }, Proc: proc,
        StandardPaths: { writableLocation: () => "mock" }, Paths: { strip: x => x },
        outputs: { "DSI-1": y900 }, fetchOutputs() {}, log: { info() {}, warn() {} },
        replaceFileCommand(path, content) { saved.push(content); return "mock-write"; }
    });
    const events = { revision: 0, writing: false };
    const current = context.y900WriteGuard(true, () => events.revision);
    const preferences = { "DSI-1": { vrrOnDemand: false } };
    const tx = { data: target, settings: preferences, current, content: niri.buildOutputsConfig(target, preferences) };
    const request = model.y900Request(target["DSI-1"], preferences["DSI-1"]);
    const verify = (done, apply) => context.verifyY900(request, {
        current, apply, done, timeout() {}, defer(read) { events.retry = read; },
        read(receive) { events.read = receive; }
    });
    const end = ok => results.push({ ok, written: !!tx.written });
    const save = ok => ok ? context.y900Persist(tx, niri, {
        writing(active) { events.writing = active; },
        watch(loaded, expire) { Object.assign(events, { loaded, expire }); },
        reload(done) { events.reload = done; },
        stop() { events.loaded = events.expire = null; },
        verify, done: end
    }) : end(false);
    const config = { mode: model.formatMode(target["DSI-1"].modes[target["DSI-1"].current_mode]), vrr: enable };
    verify(save, done => context.applyY900Commands(config, !enable, current,
        (command, reply) => niri.applyOutputConfig("DSI-1", command, reply), done));
    const take = expected => {
        const job = jobs.shift();
        assert.equal(job?.name, expected);
        return job;
    };
    if (enable) {
        const on = take("niri-output-config-DSI-1");
        assert.match(on.argv[2], /vrr on/);
        assert.doesNotMatch(on.argv[2], / mode /);
        on.done("", 0);
    }
    const mode = take("niri-output-config-DSI-1");
    assert.match(mode.argv[2], /mode 3840x2560@90\.000/);
    assert.equal(mode.argv[2].includes("vrr off"), !enable);
    mode.done("", 0);
    function report(fields = {}, scan = enable ? 3 : 2) {
        const live = { ...y900, current_mode: scan, y900_dfps: { ...policy, ...fields } };
        const receive = events.read;
        events.read = null;
        receive(model.y900Snapshot(JSON.stringify({ "DSI-1": live }), "DSI-1"));
    }
    return { events, jobs, saved, results, tx, take, report };
}

test("Y900 preview, KDL write, reload and readback preserve manual 90 across both live rates", () => {
    for (const enable of [true, false]) {
        const { events, jobs, saved, results, take, report } = displayTransaction(enable);
        report({ pending: true });
        assert.equal(saved.length, 0);
        events.retry();
        report();
        assert.equal(saved.length, 1);
        assert.ok(events.writing);
        assert.match(saved[0], /3840x2560@90\.000/);
        assert.equal(saved[0].includes("variable-refresh-rate"), enable);
        take("niri-write-outputs").done("", 0);
        if (enable) events.loaded();
        events.reload(true);
        if (!enable) events.loaded();
        assert.deepEqual(results, []);
        report({}, enable ? 0 : 2);
        assert.deepEqual(results, [{ ok: true, written: true }]);
        assert.ok(!events.writing && !events.loaded && !jobs.length);
    }
});

test("Y900 aborts stale writes and distinguishes failed readback after the file changed", () => {
    for (const fault of ["driver", "hotplug", "edited", "write", "late", "reload-timeout", "unplugged"]) {
        const { events, jobs, saved, results, tx, take, report } = displayTransaction(true);
        if (fault === "hotplug") events.revision++;
        if (fault === "edited") tx.data["DSI-1"].logical.scale = 2;
        report({ fault: fault === "driver" });
        const written = ["late", "reload-timeout", "unplugged"].includes(fault);
        if (written || fault === "write") {
            if (fault === "unplugged") events.revision++;
            take("niri-write-outputs").done("", fault === "write" ? 1 : 0);
            if (fault === "late") {
                events.reload(true);
                events.loaded();
                report({ fault: true });
            } else if (fault === "reload-timeout") {
                events.reload(true);
                events.expire();
            }
            assert.equal(saved.length, 1);
        } else {
            assert.equal(saved.length, 0);
        }
        assert.deepEqual(results, [{ ok: false, written }]);
        assert.ok(!events.writing && !events.loaded && !jobs.length);
    }
});

test("single-panel DFPS events do not wake battery sync or replace queued power changes", () => {
    let starts = 0;
    const service = serviceFunctions("RefreshRateService", ["requestSync"], {
        y900Dfps: { enabled: true }, _pendingReason: "",
        NiriService: { outputs: { "DSI-1": y900 } },
        WlrOutputService: { outputs: [panelHead()] },
        syncDebounce: { restart() { starts++; } }
    });
    service.requestSync("power-change");
    for (const rate of [60000, 120000, 60000, 120000]) {
        service.WlrOutputService.outputs = [panelHead(rate)];
        service.requestSync("output-change");
    }
    assert.equal(starts, 1);
    assert.equal(service._pendingReason, "power-change");
    service.WlrOutputService.outputs.push({ name: "DP-1" });
    service.requestSync("output-change");
    service.WlrOutputService.outputs.pop();
    service.NiriService.outputs["DP-1"] = {};
    service.requestSync("output-change");
    delete service.NiriService.outputs["DP-1"];
    service.y900Dfps = null;
    service.requestSync("output-change");
    assert.equal(starts, 4);
});

test("battery and AC reconciliation skip DFPS and its fixed fallback without skipping external monitors", () => {
    const applied = [];
    const stored = [];
    const service = serviceFunctions("RefreshRateService", ["applyBatteryTargets", "applyConfiguredTargets"], {
        CompositorService: { isNiri: true }, root: { _lastAppliedTargets: {} },
        NiriService: { outputs: { "DSI-1": y900, "DP-1": { ...y900, name: "DP-1" } },
            applyOutputConfig: name => applied.push(name) },
        computeTargetMode: () => ({ mode: y900.modes[2], value: "3840x2560@90.000" }),
        batteryRefreshRateTarget: 60000, batteryRefreshRateTolerance: 1000,
        storePreviousRefreshMode: name => stored.push(name), cascadeGuard: { restart() {} }, log: { info() {} }
    });
    for (const enabled of [true, false, "waiting", null]) {
        applied.length = stored.length = 0;
        service.y900AwaitingSnapshot = enabled === "waiting";
        service.y900Dfps = enabled === null ? null : dfps(panelHead(), { enabled, manual_millihz: 144000 });
        service.applyBatteryTargets("power-change");
        service.applyConfiguredTargets("AC", "power-change");
        const expected = enabled === null ? ["DSI-1", "DP-1"] : ["DP-1"];
        assert.deepEqual(stored, expected);
        assert.deepEqual(applied, expected.concat(expected));
    }
});
