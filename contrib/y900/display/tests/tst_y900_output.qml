// Run with Qt's qmltestrunner. No Wayland session or DMS install is required.
import QtQuick
import QtTest
import "../../../../quickshell/Common/OutputModel.js" as Model

TestCase {
    name: "Y900Output"

    readonly property string board: "lenovo-tb522fu"
    readonly property string connector: "DSI-1"

    function panel(scanout) {
        const modes = [30, 60, 90, 120, 144].map(hz => ({
            id: hz, width: 3840, height: 2560, refresh: hz * 1000
        }));
        return {
            name: connector, enabled: true, modes: modes,
            currentMode: modes.find(m => m.id === scanout), scale: 2.5
        };
    }

    function ipc(manual, fault) {
        return {
            name: connector, physical_size: [275, 183],
            y900_dfps: {enabled: true, manual_millihz: manual * 1000, fault: fault}
        };
    }

    function test_manual_settings_across_scanout_changes() {
        for (const rate of [30, 60, 90, 120, 144]) {
            for (const hz of [120, 60, 120]) {
                const head = panel(hz);
                const state = Model.y900DfpsState(board, "niri", head, ipc(rate, hz === 60));
                verify(state !== null);
                const parsed = Model.outputsFromWlr([head], {}, state)[connector];
                compare(parsed.modes[parsed.current_mode].refresh_rate, rate * 1000);
                compare(parsed.vrr_supported, false);
                compare(parsed.vrr_enabled, true);
                compare(head.currentMode.refresh, hz * 1000);
                compare(state.fault, hz === 60);
            }
        }
    }

    function test_late_snapshot_does_not_replace_saved_choice() {
        const head = panel(60);
        const original = Model.outputsFromWlr([head], {})[connector];
        verify(Model.y900AwaitingSnapshot(null, "niri", head, ipc(90, false)));
        for (const rate of [90, 120]) {
            const state = Model.y900DfpsState(board, "niri", head, ipc(rate, false));
            Model.y900ResolveOriginal(original, Model.outputsFromWlr([head], {}, state)[connector]);
            compare(original.modes[original.current_mode].refresh_rate, 90000);
        }
        const external = panel(120);
        external.name = "DP-1";
        compare(Model.y900DfpsState(board, "niri", external, ipc(60, false)), null);
        compare(Model.y900DfpsState(board, "niri", head, {name: connector}), null);
    }

    function test_pending_readback_data() {
        return [
            {tag: "presented", fault: false, timeout: false, expected: true},
            {tag: "failed", fault: true, timeout: false, expected: false},
            {tag: "late-success", fault: false, timeout: true, expected: false}
        ];
    }

    function test_pending_readback(data) {
        let receive, retry, expire;
        let commands = 0;
        const results = [];
        Model.verifyY900({enabled: true, manual: 90000}, {
            current: () => true,
            timeout: callback => { expire = callback; },
            apply: callback => { commands++; callback(true); },
            read: callback => { receive = callback; },
            defer: callback => { retry = callback; },
            done: ok => results.push(ok)
        });
        const report = ipc(90, false);
        report.current_mode = 0;
        report.modes = [{width: 3840, height: 2560, refresh_rate: 60000}];
        report.y900_dfps.pending = true;
        receive(report);
        compare(results.length, 0);
        retry();
        if (data.timeout)
            expire();
        report.y900_dfps.pending = false;
        report.y900_dfps.fault = data.fault;
        receive(report);
        expire();
        compare(commands, 1);
        compare(results.length, 1);
        compare(results[0], data.expected);
    }

    function test_render_lock_preserves_scale_and_releases_on_native() {
        const fixed = {current_mode: 0, modes: [{width: 3840, height: 2560, refresh_rate: 120000}],
                       logical: {scale: 2.5}, vrr_enabled: false};
        for (const render of [{half: true}, {pending: true}]) {
            verify(Model.y900RenderLocksTiming(render));
            compare(Model.y900Request(fixed, {}, null, render).manual, 120000);
            for (const settings of [{disabled: true}, {vrrOnDemand: true}, {colorLut: "profile.cube"}])
                verify(Model.y900Request(fixed, settings, null, render).invalid);
            fixed.vrr_enabled = true;
            verify(Model.y900Request(fixed, {}, null, render).render);
            fixed.vrr_enabled = false;
            fixed.modes[0].refresh_rate = 60000;
            verify(Model.y900Request(fixed, {}, null, render).invalid);
            fixed.modes[0].refresh_rate = 120000;
            compare(fixed.logical.scale, 2.5);
        }
        for (const render of [null, {half: false, pending: false, fault: true}]) {
            verify(!Model.y900RenderLocksTiming(render));
            fixed.vrr_enabled = true;
            verify(Model.y900Request(fixed, {}, null, render).enabled);
        }
    }

    function test_render_request_data() {
        return ["half", "native", "legacy", "denied", "timeout", "fault"].map(tag => ({tag: tag, scenario: tag}));
    }

    function test_render_request(data) {
        let receive, retry, expire, ack;
        const commands = [];
        const results = [];
        const enter = data.scenario !== "native";
        Model.changeY900Render(enter, {
            current: () => true,
            timeout: callback => { expire = callback; },
            issue: (args, callback) => { commands.push(args.join(" ")); ack = callback; },
            read: callback => { receive = callback; },
            defer: callback => { retry = callback; },
            done: ok => results.push(ok)
        });
        const report = {name: connector};
        if (data.scenario === "legacy") {
            receive(report);
            compare(commands.length, 0);
        } else {
            const state = {half: !enter, pending: false, available: enter, fault: !enter};
            report.y900_render = state;
            receive(report);
            compare(commands[0], "niri msg output DSI-1 render-resolution " + (enter ? "1920x1280" : "3840x2560"));
            ack(data.scenario !== "denied");
            if (data.scenario !== "denied") {
                state.pending = true;
                state.available = false;
                receive(report);
                compare(results.length, 0);
                retry();
                if (data.scenario === "timeout")
                    expire();
                state.pending = false;
                state.half = enter;
                state.fault = !enter || data.scenario === "fault";
                receive(report);
            }
            compare(commands.length, 1);
        }
        expire();
        compare(results.length, 1);
        compare(results[0], data.scenario === "half" || data.scenario === "native");
    }

    function test_async_callback_released_on_close() {
        let reply;
        let removed = "";
        let scheduled = 0;
        const bus = {
            isConnected: true,
            dbusSubscribe: (kind, service, path, iface, signal, callback) => { reply = callback; },
            dbusUnsubscribe: id => { removed = id; }
        };
        const watch = Model.y900MonitorWatch(bus, () => { scheduled++; });
        watch.update(true);
        watch.update(false);
        reply({result: {subscriptionId: "late"}});
        compare(removed, "late");
        compare(scheduled, 0);
        watch.update(true);
        reply({result: {subscriptionId: "live"}});
        watch.onSignal("late");
        watch.onSignal("live");
        compare(scheduled, 2);
        watch.update(false);
        compare(removed, "live");
    }
}
