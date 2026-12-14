import { Cpu } from "lucide-react";
import { useCallback, useEffect, useReducer, useRef } from "react";
import {
	createInitialPackageManagerState,
	packageManagerReducer,
	type RetryablePackageAction,
} from "../../../src/webview/package-manager-state";
import type {
	PlatformItemDTO,
	PlatformWebviewRequest,
	PlatformWebviewResponse,
} from "../../../src/webview/protocol";
import {
	type PackageItem,
	PackageManager,
} from "../components/package-manager";
import { vscode } from "../vscode";

export function PlatformManager() {
	const [state, dispatch] = useReducer(
		packageManagerReducer<PlatformItemDTO>,
		undefined,
		createInitialPackageManagerState<PlatformItemDTO>,
	);
	const requestSeqRef = useRef(0);
	const lastQueryRef = useRef("");

	const sendRequest = useCallback((request: PlatformWebviewRequest) => {
		vscode.postMessage(request);
	}, []);

	const handleSearch = useCallback(
		(query: string) => {
			lastQueryRef.current = query;
			const requestId = requestSeqRef.current + 1;
			requestSeqRef.current = requestId;
			dispatch({ requestId, type: "SEARCH_START" });
			sendRequest({ query, requestId, type: "PLATFORM_SEARCH" });
		},
		[sendRequest],
	);

	const handleInstall = useCallback(
		(id: string, _isUpdate: boolean) => {
			dispatch({ id, type: "INSTALL_START" });
			sendRequest({ id, type: "PLATFORM_INSTALL" });
		},
		[sendRequest],
	);

	const handleUninstall = useCallback(
		(id: string) => {
			dispatch({ id, type: "UNINSTALL_START" });
			sendRequest({ id, type: "PLATFORM_UNINSTALL" });
		},
		[sendRequest],
	);

	const handleRefreshIndex = useCallback(() => {
		dispatch({ type: "INDEX_UPDATE_START" });
		sendRequest({ type: "PLATFORM_UPDATE_INDEX" });
	}, [sendRequest]);

	useEffect(() => {
		handleSearch("");

		const handleMessage = (event: MessageEvent) => {
			const message = event.data as PlatformWebviewResponse;
			if (!message || typeof message.type !== "string") {
				return;
			}

			switch (message.type) {
				case "PLATFORM_SEARCH_RESULTS":
					dispatch({
						data: message.data,
						requestId: message.requestId,
						type: "SEARCH_RESULTS",
					});
					break;

				case "PLATFORM_PROGRESS":
					dispatch({
						id: message.id,
						message: message.message,
						percent: message.percent,
						type: "PROGRESS",
					});
					break;

				case "PLATFORM_INSTALL_COMPLETE":
					dispatch({
						id: message.id,
						mapInstalled: (plat) =>
							plat.id === message.id
								? {
										...plat,
										installed: true,
										installedVersion: plat.latestVersion,
									}
								: plat,
						type: "INSTALL_COMPLETE",
					});
					break;

				case "PLATFORM_UNINSTALL_COMPLETE":
					dispatch({
						id: message.id,
						mapUninstalled: (plat) =>
							plat.id === message.id
								? {
										...plat,
										installed: false,
										installedVersion: undefined,
									}
								: plat,
						type: "UNINSTALL_COMPLETE",
					});
					break;

				case "PLATFORM_INDEX_UPDATED":
					dispatch({ type: "INDEX_UPDATED" });
					handleSearch(lastQueryRef.current);
					break;

				case "ERROR": {
					let failedAction: RetryablePackageAction | null = null;
					if (message.operation === "install" && message.targetId) {
						failedAction = { id: message.targetId, type: "install" };
					} else if (message.operation === "uninstall" && message.targetId) {
						failedAction = { id: message.targetId, type: "uninstall" };
					} else if (message.operation === "search") {
						failedAction = { query: lastQueryRef.current, type: "search" };
					} else if (message.operation === "update-index") {
						failedAction = { type: "update-index" };
					}

					dispatch({
						error: {
							message: message.message,
							operation: message.operation,
							retryable: message.retryable,
							targetId: message.targetId,
						},
						failedAction,
						requestId: message.requestId,
						type: "ERROR",
					});
					break;
				}
			}
		};

		window.addEventListener("message", handleMessage);
		return () => window.removeEventListener("message", handleMessage);
	}, [handleSearch]);

	const handleRetry = useCallback(() => {
		const action = state.lastFailedAction;
		if (!action) {
			return;
		}
		switch (action.type) {
			case "install":
				handleInstall(action.id, false);
				break;
			case "uninstall":
				handleUninstall(action.id);
				break;
			case "search":
				handleSearch(action.query);
				break;
			case "update-index":
				handleRefreshIndex();
				break;
		}
	}, [
		handleInstall,
		handleRefreshIndex,
		handleSearch,
		handleUninstall,
		state.lastFailedAction,
	]);

	const items: PackageItem[] = state.results.map((plat) => ({
		id: plat.id,
		name: plat.name,
		version: plat.latestVersion,
		description: plat.description,
		installed: plat.installed,
		installedVersion: plat.installedVersion,
		latestVersion: plat.latestVersion,
		metadata: {
			Maintainer: plat.maintainer,
		},
	}));

	return (
		<PackageManager
			canRetry={Boolean(state.lastFailedAction)}
			emptyIcon={<Cpu size={48} />}
			emptyMessage="No platforms found. Try updating your core index."
			error={state.error}
			icon={<Cpu className="text-[#00979C]" size={24} />}
			installingId={state.installingId}
			loading={state.loading}
			onDismissError={() => dispatch({ type: "DISMISS_ERROR" })}
			onInstall={handleInstall}
			onRefreshIndex={handleRefreshIndex}
			onRetry={handleRetry}
			onSearch={handleSearch}
			onUninstall={handleUninstall}
			placeholder="Search platforms (e.g., AVR, ESP32)..."
			progress={state.progress}
			refreshingIndex={state.refreshingIndex}
			results={items}
			title="Board Manager"
			uninstallingId={state.uninstallingId}
		/>
	);
}
