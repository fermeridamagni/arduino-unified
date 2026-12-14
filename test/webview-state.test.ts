import * as assert from "node:assert/strict";
import * as vscode from "vscode";
import {
  createInitialPackageManagerState,
  packageManagerReducer,
} from "../src/webview/package-manager-state";
import { WebviewProvider } from "../src/webview/webview-provider";

interface TestPkg {
  id: string;
  installed: boolean;
  installedVersion?: string;
  latestVersion: string;
}

suite("Webview State Machine & Single-Handler Routing Tests", () => {
  suite("packageManagerReducer", () => {
    test("clears installingId, progress, loading, and captures retryable action on ERROR", () => {
      let state = createInitialPackageManagerState<TestPkg>();
      state = packageManagerReducer(state, {
        data: [
          {
            id: "arduino:renesas_uno",
            installed: false,
            latestVersion: "1.6.0",
          },
        ],
        type: "SEARCH_RESULTS",
      });
      state = packageManagerReducer(state, {
        id: "arduino:renesas_uno",
        type: "INSTALL_START",
      });
      state = packageManagerReducer(state, {
        id: "arduino:renesas_uno",
        message: "Downloading arm-none-eabi-gcc...",
        percent: 35,
        type: "PROGRESS",
      });

      assert.strictEqual(state.installingId, "arduino:renesas_uno");
      assert.strictEqual(state.progress?.percent, 35);

      state = packageManagerReducer(state, {
        error: {
          message: "Network error: no such host",
          operation: "install",
          retryable: true,
          targetId: "arduino:renesas_uno",
        },
        failedAction: { id: "arduino:renesas_uno", type: "install" },
        type: "ERROR",
      });

      assert.strictEqual(state.installingId, null);
      assert.strictEqual(state.uninstallingId, null);
      assert.strictEqual(state.loading, false);
      assert.strictEqual(state.refreshingIndex, false);
      assert.strictEqual(state.progress, null);
      assert.strictEqual(state.error?.message, "Network error: no such host");
      assert.deepStrictEqual(state.lastFailedAction, {
        id: "arduino:renesas_uno",
        type: "install",
      });

      // Dismiss clears error and retry state
      state = packageManagerReducer(state, { type: "DISMISS_ERROR" });
      assert.strictEqual(state.error, null);
      assert.strictEqual(state.lastFailedAction, null);
    });

    test("ignores stale SEARCH_RESULTS with outdated requestId", () => {
      let state = createInitialPackageManagerState<TestPkg>();
      state = packageManagerReducer(state, {
        requestId: 1,
        type: "SEARCH_START",
      });
      state = packageManagerReducer(state, {
        requestId: 2,
        type: "SEARCH_START",
      });

      // Out-of-order response from request 1 must be dropped
      state = packageManagerReducer(state, {
        data: [{ id: "stale", installed: false, latestVersion: "1.0.0" }],
        requestId: 1,
        type: "SEARCH_RESULTS",
      });
      assert.strictEqual(state.loading, true);
      assert.strictEqual(state.results.length, 0);

      // Response from latest request 2 applies cleanly
      state = packageManagerReducer(state, {
        data: [{ id: "fresh", installed: false, latestVersion: "2.0.0" }],
        requestId: 2,
        type: "SEARCH_RESULTS",
      });
      assert.strictEqual(state.loading, false);
      assert.strictEqual(state.results.length, 1);
      assert.strictEqual(state.results[0].id, "fresh");
    });

    test("clears progress and updates installed state on INSTALL_COMPLETE", () => {
      let state = createInitialPackageManagerState<TestPkg>();
      state = packageManagerReducer(state, {
        data: [
          {
            id: "arduino:avr",
            installed: false,
            latestVersion: "1.8.6",
          },
        ],
        type: "SEARCH_RESULTS",
      });
      state = packageManagerReducer(state, {
        id: "arduino:avr",
        type: "INSTALL_START",
      });
      state = packageManagerReducer(state, {
        id: "arduino:avr",
        mapInstalled: (item) =>
          item.id === "arduino:avr"
            ? { ...item, installed: true, installedVersion: item.latestVersion }
            : item,
        type: "INSTALL_COMPLETE",
      });

      assert.strictEqual(state.installingId, null);
      assert.strictEqual(state.progress, null);
      assert.strictEqual(state.results[0].installed, true);
      assert.strictEqual(state.results[0].installedVersion, "1.8.6");
    });
  });

  suite("WebviewProvider.setMessageHandler", () => {
    test("replaces previous listener for the same panel ID so re-opening never fires duplicates", () => {
      const provider = new WebviewProvider({
        extensionPath: "/tmp",
      } as unknown as vscode.ExtensionContext);
      const emitter = new vscode.EventEmitter<unknown>();
      const fakePanel = {
        dispose: () => {},
        webview: {
          onDidReceiveMessage: emitter.event,
        },
      } as unknown as vscode.WebviewPanel;

      let firstCalls = 0;
      let secondCalls = 0;

      provider.setMessageHandler("test.panel", fakePanel, () => {
        firstCalls += 1;
      });
      provider.setMessageHandler("test.panel", fakePanel, () => {
        secondCalls += 1;
      });

      emitter.fire({ type: "PLATFORM_INSTALL", id: "arduino:renesas_uno" });

      assert.strictEqual(
        firstCalls,
        0,
        "Previous listener must be disposed when re-registering handler"
      );
      assert.strictEqual(secondCalls, 1);

      provider.dispose();
      emitter.dispose();
    });
  });
});
