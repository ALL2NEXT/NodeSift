import { invokeNative } from "../../core/ipc/transport.ts";
import { loadSettings, saveSettings } from "./data/settings.ts";
import { initNodeTestUi, type NodeTestUiOptions } from "./ui/panel.ts";

export function mountTesting(options: NodeTestUiOptions) {
  return initNodeTestUi(options, loadSettings(), saveSettings,
    request => invokeNative("run_node_test_group", { request }),
    requestId => invokeNative("cancel_node_tests", { requestId }));
}
