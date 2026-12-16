import {
	ArrowUpCircle,
	BookOpen,
	Code2,
	FolderArchive,
	GitBranch,
} from "lucide-react";
import { useCallback, useEffect, useReducer, useRef } from "react";
import {
	createInitialPackageManagerState,
	packageManagerReducer,
	type RetryablePackageAction,
} from "../../../src/webview/package-manager-state";
import type {
	LibraryItemDTO,
	LibraryWebviewRequest,
	LibraryWebviewResponse,
} from "../../../src/webview/protocol";
import {
	type PackageItem,
	PackageManager,
} from "../components/package-manager";
import { vscode } from "../vscode";

export function LibraryExplorer() {
	const [state, dispatch] = useReducer(
		packageManagerReducer<LibraryItemDTO>,
		undefined,
		createInitialPackageManagerState<LibraryItemDTO>,
	);
	const requestSeqRef = useRef(0);
	const lastQueryRef = useRef("");
	const lastUninstallVersionRef = useRef<string | undefined>(undefined);

	const sendRequest = useCallback((request: LibraryWebviewRequest) => {
		vscode.postMessage(request);
	}, []);

	const handleSearch = useCallback(
		(query: string) => {
			lastQueryRef.current = query;
			const requestId = requestSeqRef.current + 1;
			requestSeqRef.current = requestId;
			dispatch({ requestId, type: "SEARCH_START" });
			sendRequest({ query, requestId, type: "LIBRARY_SEARCH" });
		},
		[sendRequest],
	);

	const handleInstall = useCallback(
		(id: string, _isUpdate: boolean, version?: string) => {
			dispatch({ id, type: "INSTALL_START" });
			sendRequest({ name: id, type: "LIBRARY_INSTALL", version });
		},
		[sendRequest],
	);

	const handleUninstall = useCallback(
		(id: string, explicitVersion?: string) => {
			const match = state.results.find((l) => l.name === id);
			const version =
				explicitVersion ?? match?.installedVersion ?? match?.version;
			lastUninstallVersionRef.current = version;
			dispatch({ id, type: "UNINSTALL_START" });
			sendRequest({ name: id, type: "LIBRARY_UNINSTALL", version });
		},
		[sendRequest, state.results],
	);

	const handleRefreshIndex = useCallback(() => {
		dispatch({ type: "INDEX_UPDATE_START" });
		sendRequest({ type: "LIBRARY_UPDATE_INDEX" });
	}, [sendRequest]);

	const handleUpgradeAll = useCallback(() => {
		dispatch({ type: "INDEX_UPDATE_START" });
		sendRequest({ type: "LIBRARY_UPGRADE_ALL" });
	}, [sendRequest]);

	useEffect(() => {
		handleSearch("");

		const handleMessage = (event: MessageEvent) => {
			const message = event.data as LibraryWebviewResponse;
			if (!message || typeof message.type !== "string") {
				return;
			}

			switch (message.type) {
				case "LIBRARY_SEARCH_RESULTS":
				case "LIBRARY_INSTALLED_LIST":
					dispatch({
						data: message.data,
						requestId: message.requestId,
						type: "SEARCH_RESULTS",
					});
					break;

				case "LIBRARY_PROGRESS":
					dispatch({
						id: message.name,
						message: message.message,
						percent: message.percent,
						type: "PROGRESS",
					});
					break;

				case "LIBRARY_INSTALL_COMPLETE":
					dispatch({
						id: message.name,
						mapInstalled: (lib) =>
							lib.name === message.name
								? {
										...lib,
										installed: true,
										installedVersion: message.installedVersion ?? lib.version,
									}
								: lib,
						type: "INSTALL_COMPLETE",
					});
					break;

				case "LIBRARY_UNINSTALL_COMPLETE":
					dispatch({
						id: message.name,
						mapUninstalled: (lib) =>
							lib.name === message.name
								? {
										...lib,
										installed: false,
										installedVersion: undefined,
									}
								: lib,
						type: "UNINSTALL_COMPLETE",
					});
					break;

				case "LIBRARY_INDEX_UPDATED":
				case "LIBRARY_UPGRADE_ALL_COMPLETE":
					dispatch({ type: "INDEX_UPDATED" });
					handleSearch(lastQueryRef.current);
					break;

				case "ERROR": {
					let failedAction: RetryablePackageAction | null = null;
					if (message.operation === "install" && message.targetId) {
						failedAction = { id: message.targetId, type: "install" };
					} else if (message.operation === "uninstall" && message.targetId) {
						failedAction = {
							id: message.targetId,
							type: "uninstall",
							version: lastUninstallVersionRef.current,
						};
					} else if (
						message.operation === "search" ||
						message.operation === "list-installed"
					) {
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
				handleUninstall(action.id, action.version);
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

	const includesByLib = new Map(
		state.results.map((lib) => [lib.name, lib.providesIncludes]),
	);

	const items: PackageItem[] = state.results.map((lib) => {
		const metadata: Record<string, string> = {};
		metadata.Author = lib.author || "Unknown";
		if (lib.category) {
			metadata.Category = lib.category;
		}

		return {
			availableVersions: lib.availableVersions,
			id: lib.name,
			name: lib.name,
			version: lib.version || "",
			description: lib.sentence,
			installed: lib.installed,
			installedVersion: lib.installedVersion,
			latestVersion: lib.version || "",
			metadata,
		};
	});

	const isBusy =
		Boolean(state.installingId) ||
		Boolean(state.uninstallingId) ||
		Boolean(state.refreshingIndex);

	return (
		<PackageManager
			canRetry={Boolean(state.lastFailedAction)}
			emptyIcon={<BookOpen size={48} />}
			emptyMessage="No libraries found. Try searching for something else."
			error={state.error}
			extraHeaderActions={
				<>
					<button
						type="button"
						className="oled-btn px-3 py-1 text-xs disabled:cursor-not-allowed disabled:opacity-50"
						disabled={isBusy}
						onClick={() => sendRequest({ type: "LIBRARY_INSTALL_ZIP" })}
						title="Install library from local .zip archive"
					>
						<FolderArchive size={14} />
						.ZIP
					</button>
					<button
						type="button"
						className="oled-btn px-3 py-1 text-xs disabled:cursor-not-allowed disabled:opacity-50"
						disabled={isBusy}
						onClick={() => sendRequest({ type: "LIBRARY_INSTALL_GIT" })}
						title="Install library from Git URL"
					>
						<GitBranch size={14} />
						Git URL
					</button>
					<button
						type="button"
						className="oled-btn px-3 py-1 text-xs disabled:cursor-not-allowed disabled:opacity-50"
						disabled={isBusy}
						onClick={handleUpgradeAll}
						title="Update all installed libraries"
					>
						<ArrowUpCircle size={14} />
						Update All
					</button>
				</>
			}
			icon={<BookOpen className="text-[#00979C]" size={24} />}
			installingId={state.installingId}
			loading={state.loading}
			onDismissError={() => dispatch({ type: "DISMISS_ERROR" })}
			onInstall={handleInstall}
			onRefreshIndex={handleRefreshIndex}
			onRetry={handleRetry}
			onSearch={handleSearch}
			onUninstall={(id) => handleUninstall(id)}
			placeholder="Search libraries (e.g., DHT11, WiFi)..."
			progress={state.progress}
			refreshingIndex={state.refreshingIndex}
			renderExtraCardActions={(item, busy) =>
				item.installed ? (
					<button
						type="button"
						className="oled-btn px-2.5 py-1 text-xs disabled:cursor-not-allowed disabled:opacity-50"
						disabled={busy}
						onClick={() =>
							sendRequest({
								includes: includesByLib.get(item.id),
								name: item.id,
								type: "LIBRARY_INSERT_INCLUDE",
							})
						}
						title="Insert #include directive into active sketch"
					>
						<Code2 size={14} />
						#include
					</button>
				) : null
			}
			results={items}
			title="Library Manager"
			uninstallingId={state.uninstallingId}
		/>
	);
}
