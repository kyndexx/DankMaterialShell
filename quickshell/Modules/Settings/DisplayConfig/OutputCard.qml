import QtQuick
import qs.Common
import qs.Services
import qs.DCommon.Widgets
import qs.Widgets
import qs.Modules.Settings.Widgets

Column {
    id: root

    LayoutMirroring.enabled: I18n.isRtl
    LayoutMirroring.childrenInherit: true

    signal requestICCBrowse(string outputName)
    signal requestICCInfo(string outputName)

    required property string outputName
    required property var outputData
    readonly property bool isConnected: outputData?.connected ?? false
    readonly property bool isDisabled: {
        void (DisplayConfigState.pendingHyprlandChanges);
        void (DisplayConfigState.pendingNiriChanges);
        if (!root.isConnected)
            return false;
        if (CompositorService.isHyprland)
            return DisplayConfigState.getHyprlandSetting(root.outputData, root.outputName, "disabled", false);
        if (CompositorService.isNiri)
            return DisplayConfigState.getNiriSetting(root.outputData, root.outputName, "disabled", false);
        return false;
    }
    readonly property bool isLeased: {
        void (DisplayConfigState.pendingNiriChanges);
        return root.isConnected && DisplayConfigState.isNiriOutputLeased(root.outputData, root.outputName);
    }
    readonly property bool isActive: isConnected && !isDisabled && !isLeased
    readonly property bool y900Panel: DisplayConfigState.isY900Panel(outputName)
    readonly property bool y900Dfps: y900Panel && DisplayConfigState.y900Dfps !== null
    readonly property bool y900Multiple: y900Dfps && DisplayConfigState.y900Multiple
    readonly property bool y900TimingLocked: y900Panel && DisplayConfigState.y900TimingLocked
    readonly property bool chinese: I18n.localeCandidates().includes("zh")
    readonly property bool vrrSupported: DisplayConfigState.outputs[outputName]?.vrr_supported ?? false
    readonly property bool hasColorControls: isActive && ICCService.outputNames.indexOf(outputName) !== -1

    width: parent?.width ?? 0
    spacing: Theme.spacingS

    Binding {
        target: DisplayConfigState
        property: "y900CardVisible"
        when: root.y900Panel && root.isConnected
        value: root.visible
    }

    SettingsCard {
        width: parent.width
        title: DisplayConfigState.getOutputDisplayName(root.outputData, root.outputName)

        SettingsRow {
            iconName: root.isActive ? "desktop_windows" : "desktop_access_disabled"
            iconColor: root.isActive ? Theme.primary : Theme.surfaceVariantText
            title: root.y900Panel && [root.outputData?.model, root.outputData?.make].every(v => !v || v === "Unknown")
                ? (root.chinese ? I18n.tr("内置屏幕（按机型识别）") : I18n.tr("Built-in display (identified by device model)"))
                : [root.outputData?.model, root.outputData?.make].filter(part => !!part).join(" - ") || root.outputName
            subtitle: {
                if (!root.isConnected)
                    return I18n.tr("Configuration will be preserved when this display reconnects");
                if (root.isDisabled)
                    return I18n.tr("This output is disabled in the current profile");
                return "";
            }
            trailingBadge: {
                if (!root.isConnected)
                    return I18n.tr("Disconnected");
                if (root.isDisabled)
                    return I18n.tr("Disabled");
                return "";
            }

            DActionButton {
                visible: !root.isConnected
                buttonSize: Theme.iconButtonSize
                iconName: "delete"
                iconSize: Theme.iconSizeMedium
                iconColor: Theme.error
                Accessible.name: I18n.tr("Delete")
                anchors.verticalCenter: parent.verticalCenter
                onClicked: DisplayConfigState.deleteDisconnectedOutput(root.outputName)
            }
        }

        SettingsDropdownRow {
            visible: root.isActive
            settingKey: "displayOutputMode"
            enabled: !root.y900Multiple && !root.y900TimingLocked
            text: I18n.tr("Resolution & refresh")
            description: {
                if (root.y900TimingLocked)
                    return DisplayConfigState.y900RestoreHint;
                if (root.y900Multiple)
                    return root.chinese ? I18n.tr("仅内屏启用时才能更改手动档位。") : I18n.tr("Change the fixed rate when only the built-in display is active.");
                if (root.y900Dfps)
                    return root.chinese ? I18n.tr("这里显示手动档位。选档会关闭自动切换。") : I18n.tr("This shows the fixed rate. Selecting a mode turns off automatic switching.");
                if (root.y900Panel && !root.vrrSupported && NiriService.outputs[root.outputName]?.vrr_supported === false)
                    return root.chinese ? I18n.tr("当前驱动只报告固定刷新率。") : I18n.tr("The driver reports fixed rates only.");
                return "";
            }
            currentValue: {
                const pendingMode = DisplayConfigState.getPendingValue(root.outputName, "mode");
                if (pendingMode)
                    return pendingMode;
                const data = DisplayConfigState.outputs[root.outputName];
                if (!data?.modes || data?.current_mode === undefined)
                    return "Auto";
                const mode = data.modes[data.current_mode];
                return mode ? DisplayConfigState.formatMode(mode) : "Auto";
            }
            options: {
                const data = DisplayConfigState.outputs[root.outputName];
                if (!data?.modes)
                    return ["Auto"];
                return data.modes.map(mode => DisplayConfigState.formatMode(mode));
            }
            onValueChanged: value => {
                DisplayConfigState.setPendingChange(root.outputName, "mode", value);
                if (root.y900Dfps)
                    refreshRow.setRefresh(false, false);
                const snapped = DisplayConfigState.snapScale(root.outputName, root.outputData, scaleRow.currentScale);
                if (!isNaN(snapped) && Math.abs(snapped - scaleRow.currentScale) > scaleRow.scaleTolerance)
                    DisplayConfigState.setPendingChange(root.outputName, "scale", snapped);
            }
        }

        SettingsDropdownRow {
            id: logicalSizeRow

            readonly property bool rendering: root.y900Panel && NiriService.outputs[root.outputName]?.y900_render != null
            readonly property var renderState: DisplayConfigState.y900Render
            readonly property var presets: root.y900Panel && root.isActive && !rendering ? DisplayConfigState.y900LogicalSizes(root.outputData, root.outputName) : []
            readonly property int selected: rendering ? (renderState ? Number(renderState.half) : -1)
                : presets.findIndex(o => Math.abs(o.scale - scaleRow.currentScale) < scaleRow.scaleTolerance)
            visible: root.isActive && (rendering || presets.length > 0)
            enabled: !rendering || DisplayConfigState.y900CanRender
            text: rendering ? (root.chinese ? I18n.tr("渲染分辨率") : I18n.tr("Rendering resolution"))
                : (root.chinese ? I18n.tr("桌面分辨率（缩放）") : I18n.tr("Desktop resolution (scaling)"))
            description: {
                if (!rendering)
                    return root.chinese ? I18n.tr("仅调整桌面缩放，渲染分辨率和内屏输出保持不变。") : I18n.tr("Changes desktop scaling only. Rendering and panel resolutions stay the same.");
                if (!renderState || (renderState.fault && !renderState.half))
                    return root.chinese ? I18n.tr("渲染状态异常，暂不能启用硬件放大。") : I18n.tr("Hardware scaling is unavailable after a rendering error.");
                if (renderState.pending || DisplayConfigState.y900Busy)
                    return root.chinese ? I18n.tr("正在确认内屏状态…") : I18n.tr("Checking the built-in display…");
                if (DisplayConfigState.validatingConfig || DisplayConfigState.y900Preview || (!renderState.half && DisplayConfigState.hasPendingChanges))
                    return root.chinese ? I18n.tr("请先完成其他显示设置的应用或取消操作。") : I18n.tr("Finish applying or cancel other display changes first.");
                if (!enabled)
                    return root.chinese ? I18n.tr("请仅启用内屏，关闭 HDR、校色和可变刷新率，选择 3840 × 2560、120 Hz 并应用。") : I18n.tr("Use only the built-in display. Turn off HDR, color calibration and variable refresh, select 3840 × 2560 at 120 Hz and apply.");
                return root.chinese ? I18n.tr("立即生效，仅限本次登录。节能模式由硬件放大至原生尺寸，实际省电效果因应用而异。") : I18n.tr("Takes effect immediately for this login only. Hardware upscales to native size. Power savings vary by app.");
            }
            options: rendering ? (root.chinese ? [I18n.tr("原生 3840 × 2560"), I18n.tr("节能 1920 × 1280")]
                : [I18n.tr("Native 3840 × 2560"), I18n.tr("Power saving 1920 × 1280")]) : presets.map(o => o.width + " × " + o.height)
            currentValue: selected >= 0 ? options[selected] : I18n.tr("Custom")
            onValueChanged: value => {
                const index = options.indexOf(value);
                if (index < 0 || index === selected)
                    return;
                if (rendering)
                    DisplayConfigState.setY900Render(index === 1);
                else
                    DisplayConfigState.setPendingChange(root.outputName, "scale", presets[index].scale);
            }
        }

        SettingsRow {
            id: scaleRow

            readonly property real scaleTolerance: 0.005
            readonly property string customLabel: I18n.tr("Custom", "dropdown option that opens a custom value input") + "…"
            property bool customMode: false
            readonly property real currentScale: {
                const pendingScale = DisplayConfigState.getPendingValue(root.outputName, "scale");
                if (pendingScale !== undefined)
                    return pendingScale;
                return root.outputData?.logical?.scale || 1.0;
            }
            readonly property var scaleOptions: {
                void (DisplayConfigState.pendingChanges);
                const values = DisplayConfigState.getScalePresetValues(root.outputName, root.outputData).concat([currentScale]);
                const valueByLabel = {};
                for (const value of values) {
                    const label = DisplayConfigState.formatScaleOption(root.outputName, root.outputData, value);
                    if (valueByLabel[label] === undefined)
                        valueByLabel[label] = value;
                }
                const labels = Object.keys(valueByLabel).sort((a, b) => valueByLabel[a] - valueByLabel[b]);
                return {
                    "labels": labels.concat([customLabel]),
                    "valueByLabel": valueByLabel
                };
            }
            readonly property string currentLabel: {
                void (DisplayConfigState.pendingChanges);
                return DisplayConfigState.formatScaleOption(root.outputName, root.outputData, currentScale);
            }

            function enterCustomMode() {
                customMode = true;
                scaleInput.text = DisplayConfigState.formatScaleLabel(currentScale);
                scaleInput.forceActiveFocus();
                scaleInput.selectAll();
            }

            function leaveCustomMode() {
                customMode = false;
                scaleDropdown.currentValue = currentLabel;
            }

            function applyCustomScale() {
                if (!customMode)
                    return;
                const snapped = DisplayConfigState.snapScale(root.outputName, root.outputData, parseFloat(scaleInput.text));
                if (!isNaN(snapped))
                    DisplayConfigState.setPendingChange(root.outputName, "scale", snapped);
                leaveCustomMode();
            }

            visible: root.isActive
            settingKey: "displayOutputScale"
            title: I18n.tr("Scale")
            onCurrentLabelChanged: scaleDropdown.currentValue = currentLabel

            DDropdown {
                id: scaleDropdown
                downKeyOpens: false
                backgroundColor: SettingsMetrics.controlSurface
                visible: !scaleRow.customMode
                width: Math.min(dropdownWidth, scaleRow.width - SettingsMetrics.rowPaddingH * 2)
                Accessible.name: scaleRow.title
                options: scaleRow.scaleOptions.labels
                focusReturnTarget: scaleRow.customMode ? scaleInput : null
                Component.onCompleted: currentValue = scaleRow.currentLabel
                onValueChanged: value => {
                    if (value === scaleRow.customLabel) {
                        scaleRow.enterCustomMode();
                        return;
                    }
                    const mapped = scaleRow.scaleOptions.valueByLabel[value];
                    if (mapped !== undefined)
                        DisplayConfigState.setPendingChange(root.outputName, "scale", mapped);
                }
            }

            DTextField {
                id: scaleInput
                visible: scaleRow.customMode
                outlined: true
                leftIconName: "zoom_in"
                width: scaleDropdown.width
                placeholderText: "0.25 - 4"
                Accessible.name: scaleRow.title
                onAccepted: scaleRow.applyCustomScale()
                onEditingFinished: scaleRow.applyCustomScale()
                Keys.onEscapePressed: scaleRow.leaveCustomMode()
            }
        }

        SettingsDropdownRow {
            visible: root.isActive
            settingKey: "displayOutputTransform"
            text: I18n.tr("Transform", "noun, display rotation and flip dropdown label")
            currentValue: {
                const pendingTransform = DisplayConfigState.getPendingValue(root.outputName, "transform");
                if (pendingTransform)
                    return DisplayConfigState.getTransformLabel(pendingTransform);
                return DisplayConfigState.getTransformLabel(root.outputData?.logical?.transform ?? "Normal");
            }
            options: [I18n.tr("Normal", "display rotation option", true), "90°", "180°", "270°", I18n.tr("Flipped", "display transform option, mirrored output"), I18n.tr("Flipped 90°"), I18n.tr("Flipped 180°"), I18n.tr("Flipped 270°")]
            onValueChanged: value => DisplayConfigState.setPendingChange(root.outputName, "transform", DisplayConfigState.getTransformValue(value))
        }

        SettingsToggleRow {
            visible: root.isActive && root.vrrSupported && !CompositorService.isHyprland && !CompositorService.isNiri
            text: I18n.tr("Variable refresh rate")
            checked: {
                const pendingVrr = DisplayConfigState.getPendingValue(root.outputName, "vrr");
                if (pendingVrr !== undefined)
                    return pendingVrr;
                return DisplayConfigState.outputs[root.outputName]?.vrr_enabled ?? false;
            }
            onToggled: checked => DisplayConfigState.setPendingChange(root.outputName, "vrr", checked)
        }

        SettingsDropdownRow {
            readonly property var hyprlandCaps: {
                void (DisplayConfigState.pendingHyprlandChanges);
                return DisplayConfigState.getHyprlandCaps(root.outputData, root.outputName);
            }
            readonly property bool capable: hyprlandCaps?.vrr ?? true
            // Index - 1 is the Lua vrr value; -1 leaves it unset so misc:vrr applies.
            readonly property var modeLabels: [I18n.tr("Default (Global)"), I18n.tr("Off"), I18n.tr("On", "adjective, enabled state"), I18n.tr("Fullscreen only")]

            visible: root.isActive && CompositorService.isHyprland && (hyprlandCaps !== null || root.vrrSupported)
            enabled: capable
            text: I18n.tr("Variable refresh rate")
            description: capable ? "" : I18n.tr("This display does not report VRR support")
            options: modeLabels
            currentValue: {
                void (DisplayConfigState.pendingHyprlandChanges);
                void (DisplayConfigState.savedParsedOutputs);
                const mode = DisplayConfigState.getHyprlandVrrMode(root.outputData, root.outputName);
                return modeLabels[mode === undefined ? 0 : Math.min(mode, 2) + 1];
            }
            onValueChanged: value => DisplayConfigState.setHyprlandVrrMode(root.outputData, root.outputName, modeLabels.indexOf(value) - 1)
        }

        SettingsDropdownRow {
            id: refreshRow
            readonly property bool demandSelected: !!DisplayConfigState.getNiriSetting(root.outputData, root.outputName, "vrrOnDemand", false)
            readonly property bool faultAfterOff: root.y900Dfps && !!DisplayConfigState.y900Dfps?.fault && !DisplayConfigState.y900Dfps.enabled
            visible: root.isActive && (root.vrrSupported || root.y900Dfps) && CompositorService.isNiri
            enabled: !faultAfterOff && !root.y900Multiple && !root.y900TimingLocked
            description: {
                if (root.y900TimingLocked)
                    return DisplayConfigState.y900RestoreHint;
                if (root.y900Dfps) {
                    if (root.y900Multiple) {
                        if (DisplayConfigState.y900Dfps?.fault)
                            return root.chinese ? I18n.tr("切档故障仍未解除。请先停用外接屏，再检查内屏档位。") : I18n.tr("The refresh fault persists. Disable external displays before checking the panel rate.");
                        return root.chinese ? I18n.tr("多屏时暂停自动切档，保留原设置。") : I18n.tr("Automatic switching pauses while another display is active. Your setting is preserved.");
                    }
                    if (faultAfterOff)
                        return root.chinese ? I18n.tr("已关闭自动切换，但故障仍未解除。请在上方手动选择其他固定档位。") : I18n.tr("Automatic switching is off. The fault persists. Select a different fixed rate above.");
                    if (DisplayConfigState.y900Dfps?.fault)
                        return root.chinese ? I18n.tr("自动切换已暂停。请选择关闭并应用，或在上方手动选择固定档位。") : I18n.tr("Automatic switching paused after an error. Apply Off or select a fixed rate above.");
                    return root.chinese
                        ? I18n.tr("静止时 60 Hz，触摸、滑动或画面运动时 120 Hz。两档切换不使用硬件 VRR。关闭恢复手动档位。切入或切出其他档位时可能闪屏。")
                        : I18n.tr("On switches between 60 Hz at rest and 120 Hz on touch, scrolling or motion without using hardware VRR. Off restores the fixed rate. Switching to or from other rates may flicker.");
                }
                if (root.y900Panel && NiriService.outputs[root.outputName]?.vrr_supported === false)
                    return root.chinese ? I18n.tr("当前驱动只报告固定刷新率，打开此开关不代表可变刷新率生效。") : I18n.tr("The driver reports fixed rates only. This switch cannot confirm variable refresh.");
                return "";
            }
            text: I18n.tr("Variable refresh rate")
            options: root.y900Dfps && !demandSelected ? [I18n.tr("Off"), I18n.tr("On")]
                : [I18n.tr("Off"), I18n.tr("On"), I18n.tr("On-demand", "variable refresh rate option on niri")]
            currentValue: {
                if (demandSelected)
                    return I18n.tr("On-demand");
                const pendingVrr = DisplayConfigState.getPendingValue(root.outputName, "vrr");
                const vrrEnabled = pendingVrr !== undefined ? pendingVrr : (DisplayConfigState.outputs[root.outputName]?.vrr_enabled ?? false);
                return vrrEnabled ? I18n.tr("On") : I18n.tr("Off");
            }
            onValueChanged: value => setRefresh(value !== I18n.tr("Off"), value === I18n.tr("On-demand"))
            function setRefresh(enabled, demand) {
                DisplayConfigState.setPendingChange(root.outputName, "vrr", enabled);
                if (!root.y900Dfps || demandSelected || demand)
                    DisplayConfigState.setNiriSetting(root.outputData, root.outputName, "vrrOnDemand", demand || null);
            }
        }

        SettingsRow {
            id: colorProfileRow

            readonly property var iccInfo: ICCService.status[root.outputName]
            readonly property bool hasProfile: iccInfo !== undefined

            visible: root.hasColorControls
            title: I18n.tr("Color Profile", "Display Config output card label for the per-monitor ICC profile row")
            subtitle: {
                if (!hasProfile)
                    return I18n.tr("No profile", "Display Config output card ICC row when the output has no profile applied");
                return iccInfo.description || iccInfo.path || I18n.tr("Active", "Active");
            }
            subtitleColor: hasProfile ? Theme.success : Theme.surfaceVariantText

            DActionButton {
                visible: colorProfileRow.hasProfile
                buttonSize: Theme.iconButtonSize
                iconName: "info"
                iconSize: Theme.iconSizeMedium
                Accessible.name: I18n.tr("Info")
                anchors.verticalCenter: parent.verticalCenter
                onClicked: root.requestICCInfo(root.outputName)
            }

            DActionButton {
                visible: colorProfileRow.hasProfile
                buttonSize: Theme.iconButtonSize
                iconName: "close"
                iconSize: Theme.iconSizeMedium
                iconColor: Theme.error
                Accessible.name: I18n.tr("Remove")
                anchors.verticalCenter: parent.verticalCenter
                onClicked: ICCService.removeICC(root.outputName)
            }

            DButton {
                text: I18n.tr("Browse", "Browse")
                iconName: "folder_open"
                anchors.verticalCenter: parent.verticalCenter
                onClicked: root.requestICCBrowse(root.outputName)
            }
        }

        SettingsSliderRow {
            readonly property int outputTemperature: ICCService.outputTemps[root.outputName] ?? 0

            visible: root.hasColorControls
            text: I18n.tr("Color Temperature", "Color Temperature")
            valueLabel: outputTemperature === 0 && !dragging ? I18n.tr("Default", "Default") : ""
            minimum: NightModeService.minColorTemperature
            maximum: NightModeService.maxColorTemperature
            step: 100
            unit: "K"
            value: outputTemperature === 0 ? NightModeService.neutralColorTemperature : outputTemperature
            modified: outputTemperature !== 0
            resetByKeys: false
            onResetRequested: ICCService.setOutputTemp(root.outputName, 0)
            onSliderDragFinished: finalValue => ICCService.setOutputTemp(root.outputName, finalValue)
        }
    }

    Loader {
        readonly property string compositorSettingsSource: {
            switch (CompositorService.compositor) {
            case "niri":
                return "NiriOutputSettings.qml";
            case "hyprland":
                return "HyprlandOutputSettings.qml";
            default:
                return "";
            }
        }

        width: parent.width
        active: root.isConnected && compositorSettingsSource !== ""
        visible: active
        source: compositorSettingsSource
        onLoaded: {
            item.outputName = root.outputName;
            item.outputData = root.outputData;
        }
    }
}
