import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../Services/BrightnessService.qml", import.meta.url), "utf8");
const methods = source.match(/^    function (?:updateSingleDevice|updateFromBrightnessState|brightnessDisplayValue|isDeviceUserControlled|linearToExponential|setBrightness|markDeviceUserControlled|getCurrentDeviceInfoByName|brightnessMinimum|brightnessMaximum)\([^]*?^    \}/gm);
const id = "backlight:panel";

function service() {
    const saved = { [id]: 75, other: 60 };
    const cleared = [];
    const state = vm.createContext({
        Date: { now: () => 5000 },
        saved, cleared,
        SessionData: {
            getBrightnessExponential: name => name === id,
            getBrightnessExponent: () => 1.2,
            setBrightnessUserSetValue(name, value) { saved[name] = value; },
            clearBrightnessUserSetValue(name) {
                cleared.push(name);
                delete saved[name];
            }
        },
        devices: [panel(71)], deviceMaxCache: {}, deviceBrightness: {},
        deviceBrightnessUserSet: { [id]: 75 }, userControlledDevices: {},
        currentDevice: id, pendingOsdDevices: {}, brightnessInitialized: true,
        suppressOsd: true, brightnessVersion: 0
    });
    vm.runInContext(methods.join("\n"), state);
    return state;
}

function panel(currentPercent) {
    return { id, class: "backlight", currentPercent };
}

test("a full snapshot and a device event both reject stale exponential values", () => {
    for (const full of [true, false]) {
        const state = service();
        const receive = device => full ? state.updateFromBrightnessState({ devices: [device] }) : state.updateSingleDevice(device);
        receive(panel(38));
        assert.equal(state.deviceBrightness[id], 45);
        assert.equal(state.deviceBrightnessUserSet[id], undefined);
        receive(panel(73));
        assert.equal(state.deviceBrightness[id], 77);
        assert.deepEqual(state.cleared, [id]);
        assert.deepEqual(state.saved, { other: 60 });
    }
});

test("a snapshot preserves a drag, then checks the two-point tolerance without touching linear devices", () => {
    const state = service();
    state.userControlledDevices[id] = 4001;
    state.deviceBrightness[id] = 75;
    const linear = { id: "backlight:linear", class: "backlight", currentPercent: 38 };
    state.updateFromBrightnessState({ devices: [panel(38), linear] });
    assert.equal(state.deviceBrightness[id], 75);
    assert.equal(state.deviceBrightness[linear.id], 38);
    state.userControlledDevices[id] = 4000;
    state.updateFromBrightnessState({ devices: [panel(null)] });
    assert.equal(state.deviceBrightness[id], 75);
    state.updateFromBrightnessState({ devices: [panel(73)] });
    assert.equal(state.deviceBrightness[id], 75);
    assert.deepEqual(state.cleared, []);
    state.updateFromBrightnessState({ devices: [panel(74)] });
    assert.equal(state.deviceBrightness[id], 78);
    assert.deepEqual(state.cleared, [id]);
});

test("the next settled snapshot clears an optimistic value after a failed write", () => {
    const state = service();
    Object.assign(state, {
        lastIpcDevice: id, lastIpcGroup: [],
        DMSService: {
            isConnected: true,
            sendRequest(method, params, reply) {
                assert.equal(method, "brightness.setBrightness");
                reply({ error: "rejected" });
            }
        },
        log: { error() {} }, ToastService: { showError() {} }, I18n: { tr: text => text }
    });
    state.setBrightness(90, id, true);
    assert.equal(state.saved[id], 90);
    state.Date.now = () => 6000;
    state.updateFromBrightnessState({ devices: [panel(71)] });
    assert.equal(state.deviceBrightness[id], 75);
    assert.deepEqual(state.saved, { other: 60 });
});
