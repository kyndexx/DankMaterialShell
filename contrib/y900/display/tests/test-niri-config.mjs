// node test-niri-config.mjs [--emit NEW_DIRECTORY]
// Only synthetic inputs. Run niri validate on the exported files separately.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import vm from "node:vm";

const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== "--emit" || !args[1].trim()))
    throw new Error("Usage: node test-niri-config.mjs [--emit NEW_DIRECTORY]");

const source = path => readFileSync(new URL("../../../../quickshell/" + path, import.meta.url), "utf8");
const model = vm.createContext({});
vm.runInContext(source("Common/OutputModel.js").replace(/^\.pragma.*$/m, ""), model);
const qml = source("Services/NiriService.qml");
const service = vm.createContext({ OutputModel: model, SettingsData: { displayNameMode: "name" } });
const methods = ["buildOutputsConfig", "getOutputIdentifier", "outputSettingsFor", "niriHdrMode",
    "generateHotCornersBlock", "generateLayoutBlock"];
vm.runInContext(methods.map(name => {
    const match = qml.match(new RegExp("^    function " + name + "\\([^]*?^    \\}", "m"));
    assert.ok(match, "Missing NiriService method " + name);
    return match[0];
}).join("\n"), service);

const rates = [120, 144, 90, 60, 30];
const modes = rates.map((hz, id) => ({ id, width: 3840, height: 2560, refresh: hz * 1000 }));
const dpMode = { id: 0, width: 1920, height: 1080, refresh: 59940 };
const dp = {
    name: "DP-1", modes: [dpMode], currentMode: dpMode, x: 1536, transform: 0,
    adaptiveSyncSupported: true, adaptiveSync: 1
};
const dpSettings = { "DP-1": { vrrOnDemand: true } };
const externalOnly = service.buildOutputsConfig(model.outputsFromWlr([dp], {}, null), dpSettings);
const external = model.parseNiriOutputs(externalOnly)["DP-1"];
assert.equal(model.formatMode(external.modes[0]), "1920x1080@59.940");
assert.equal(external.vrr_on_demand, true);
assert.equal(external.logical.x, 1536);

function generate(manual, enabled, scanout, dual = false, onDemand = false, half = false) {
    const head = {
        name: "DSI-1", modes, currentMode: modes[rates.indexOf(scanout)], scale: 2.5,
        transform: 0, adaptiveSyncSupported: false, adaptiveSync: 0
    };
    const report = {
        name: head.name, physical_size: [275, 183], current_mode: head.currentMode.id,
        y900_dfps: { enabled, manual_millihz: manual * 1000, fault: false, pending: false }
    };
    if (half) {
        report.y900_render = {half: true, available: false, pending: false, fault: false};
        assert.equal(model.y900RenderState(report).half, true);
    }
    const state = model.y900DfpsState("lenovo-tb522fu", "niri", head, report);
    assert.ok(state);
    const heads = dual ? [dp, head] : [head];
    const live = model.outputsFromWlr(heads, {}, state);
    const settings = { ...(dual ? dpSettings : {}), "DSI-1": { vrrOnDemand: onDemand } };
    assert.equal(live[head.name].vrr_supported, false);
    const kdl = service.buildOutputsConfig(live, settings);
    const parsed = model.parseNiriOutputs(kdl);
    assert.deepEqual(Object.keys(parsed), dual ? ["DSI-1", "DP-1"] : ["DSI-1"]);
    if (dual)
        assert.deepEqual(parsed[dp.name], external);
    const panel = parsed[head.name];
    const expectedMode = "3840x2560@" + manual + ".000";
    assert.equal(model.formatMode(panel.modes[0]), expectedMode);
    assert.equal(panel.logical.scale, 2.5);
    assert.equal(panel.disabled, false);
    assert.equal(panel.vrr_enabled, enabled || onDemand);
    assert.equal(panel.vrr_on_demand, onDemand);
    const request = model.y900Request(panel, { vrrOnDemand: panel.vrr_on_demand });
    assert.equal(request.manual, manual * 1000);
    assert.equal(request.enabled, enabled);

    // Restore the serialized profile against raw WLR modes, without the IPC projection.
    const outputs = {};
    for (const [name, output] of Object.entries(live))
        outputs[name] = model.outputNeutralConfig(name, output, settings, {}, "name", "niri");
    const profile = JSON.parse(JSON.stringify({ outputs }));
    assert.doesNotMatch(JSON.stringify(profile), /y900_render|render-resolution|1920x1280/);
    assert.equal(profile.outputs[head.name].mode, expectedMode);
    assert.equal(profile.outputs[head.name].vrr, enabled);
    const raw = model.outputsFromWlr(heads, {}, null);
    const restored = model.outputsDataFromConfigEntry(profile, raw, "name", "niri");
    const saved = Object.fromEntries(Object.entries(profile.outputs).map(([name, cfg]) => [name, cfg.niri]));
    assert.equal(restored[head.name].current_mode, rates.indexOf(manual));
    assert.equal(service.buildOutputsConfig(restored, saved), kdl);
    return kdl;
}

const samples = new Map();
for (const manual of rates) {
    const fixed = generate(manual, false, manual);
    const automatic = generate(manual, true, 60);
    assert.equal(generate(manual, true, 120), automatic);
    samples.set("fixed-" + manual + ".kdl", fixed);
    samples.set("auto-" + manual + ".kdl", automatic);
}
assert.equal(generate(120, false, 120, false, false, true), samples.get("fixed-120.kdl"));
samples.set("dual-fixed.kdl", generate(90, false, 90, true));
samples.set("dual-auto.kdl", generate(90, true, 120, true));
samples.set("panel-on-demand.kdl", generate(90, false, 90, false, true));

if (args.length) {
    // A single exclusive mkdir rejects even empty existing directories and symlinks.
    const target = resolve(args[1]);
    mkdirSync(target, { recursive: false, mode: 0o700 });
    for (const [name, kdl] of samples)
        writeFileSync(join(target, name), kdl, { flag: "wx", mode: 0o600 });
}
console.log("DMS KDL round trips passed for " + samples.size + " configurations" + (args.length ? " (exported)" : ""));
