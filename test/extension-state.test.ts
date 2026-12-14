import * as assert from "node:assert/strict";
import {
  ExtensionStateStore,
  formatFriendlyError,
} from "../src/state/extension-state";

suite("ExtensionStateStore & Error Classification Unit Tests", () => {
  let store: ExtensionStateStore;

  setup(() => {
    store = new ExtensionStateStore();
  });

  teardown(() => {
    store.dispose();
  });

  suite("CLI Readiness State Transitions", () => {
    test("waitUntilCliReady resolves immediately when already ready", async () => {
      store.setCliState("ready");
      await store.waitUntilCliReady(100);
      assert.strictEqual(store.getState().cli.status, "ready");
    });

    test("waitUntilCliReady waits while initializing and resolves once ready", async () => {
      store.setCliState("initializing");
      const pending = store.waitUntilCliReady(500);

      setTimeout(() => {
        store.setCliState("ready");
      }, 20);

      await pending;
      assert.strictEqual(store.getState().cli.status, "ready");
    });

    test("waitUntilCliReady rejects with clear message when CLI transitions to error or missing", async () => {
      store.setCliState("initializing");
      const pending = store.waitUntilCliReady(500);

      setTimeout(() => {
        store.setCliState("missing");
      }, 15);

      await assert.rejects(pending, /Arduino CLI is not installed/);
    });

    test("waitUntilCliReady rejects on timeout when CLI never finishes starting", async () => {
      store.setCliState("initializing");
      await assert.rejects(store.waitUntilCliReady(30), /Timed out waiting/);
    });
  });

  suite("Exclusive Operations & State Notifications", () => {
    test("runExclusiveOperation blocks overlapping operations and resets to idle on error", async () => {
      let releaseFirst: (() => void) | undefined;
      const firstPromise = store.runExclusiveOperation(
        "installing-platform",
        "arduino:renesas_uno",
        async (reportProgress) => {
          reportProgress("Downloading...", 42);
          assert.strictEqual(store.getState().operation.percent, 42);
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
          throw new Error("network dropped");
        }
      );

      assert.strictEqual(
        store.getState().operation.kind,
        "installing-platform"
      );

      await assert.rejects(
        store.runExclusiveOperation("compiling", "Blink", async () => {}),
        /already in progress/
      );

      releaseFirst?.();
      await assert.rejects(firstPromise, /network dropped/);
      assert.strictEqual(store.getState().operation.kind, "idle");
    });
  });

  suite("formatFriendlyError Classification", () => {
    test("classifies DNS lookup failures as retryable network errors", () => {
      const info = formatFriendlyError(
        new Error(
          '13 INTERNAL: Download failed: Head "https://downloads.arduino.cc/tools/gcc.tar.bz2": dial tcp: lookup downloads.arduino.cc: no such host'
        )
      );
      assert.strictEqual(info.retryable, true);
      assert.ok(info.message.includes("Network error"));
      assert.ok(info.message.includes("no such host"));
    });

    test("extracts missingPlatformId from FAILED_PRECONDITION compile errors", () => {
      const info = formatFriendlyError(
        new Error(
          "9 FAILED_PRECONDITION: Platform 'arduino:renesas_uno' not found: platform not installed"
        )
      );
      assert.strictEqual(info.missingPlatformId, "arduino:renesas_uno");
      assert.strictEqual(info.retryable, false);
    });

    test("classifies uninitialized gRPC instance errors cleanly", () => {
      const info = formatFriendlyError(
        new Error("No instance created. Call createInstance() first.")
      );
      assert.strictEqual(info.retryable, true);
      assert.ok(info.message.includes("still initializing"));
    });
  });
});
