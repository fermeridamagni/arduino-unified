import { Cpu, Globe, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import {
	createInitialPackageManagerState,
	packageManagerReducer,
	type RetryablePackageAction,
} from "../../../src/webview/package-manager-state";
import type {
	BoardUrlPresetDTO,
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
	const [showUrlsDrawer, setShowUrlsDrawer] = useState(false);
	const [boardUrls, setBoardUrls] = useState<string[]>([]);
	const [presets, setPresets] = useState<BoardUrlPresetDTO[]>([]);
	const [customUrl, setCustomUrl] = useState("");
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
		(id: string, _isUpdate: boolean, version?: string) => {
			dispatch({ id, type: "INSTALL_START" });
			sendRequest({ id, type: "PLATFORM_INSTALL", version });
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

	const saveBoardUrls = useCallback(
		(nextUrls: string[]) => {
			setBoardUrls(nextUrls);
			dispatch({ type: "INDEX_UPDATE_START" });
			sendRequest({ type: "PLATFORM_SET_URLS", urls: nextUrls });
		},
		[sendRequest],
	);

	const togglePresetUrl = useCallback(
		(url: string) => {
			const exists = boardUrls.includes(url);
			const next = exists
				? boardUrls.filter((u) => u !== url)
				: [...boardUrls, url];
			saveBoardUrls(next);
		},
		[boardUrls, saveBoardUrls],
	);

	const handleAddCustomUrl = useCallback(() => {
		const trimmed = customUrl.trim();
		if (!trimmed || boardUrls.includes(trimmed)) {
			return;
		}
		setCustomUrl("");
		saveBoardUrls([...boardUrls, trimmed]);
	}, [boardUrls, customUrl, saveBoardUrls]);

	useEffect(() => {
		handleSearch("");
		sendRequest({ type: "PLATFORM_GET_URLS" });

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
										installedVersion:
											message.installedVersion ?? plat.latestVersion,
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

				case "PLATFORM_URLS_UPDATED":
					setBoardUrls(message.urls);
					setPresets(message.presets);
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
	}, [handleSearch, sendRequest]);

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
		availableVersions: plat.availableVersions,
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
			extraHeaderActions={
				<button
					type="button"
					className="oled-btn px-3 py-1 text-xs"
					onClick={() => setShowUrlsDrawer((prev) => !prev)}
					title="Manage 3rd-party Board Manager URLs (ESP32, ESP8266, RP2040, STM32...)"
				>
					<Globe size={14} />
					Board URLs ({boardUrls.length})
				</button>
			}
			extraTopContent={
				showUrlsDrawer ? (
					<div className="oled-card mb-4 space-y-3 p-4">
						<div className="flex items-center justify-between">
							<h2 className="font-semibold text-sm text-white">
								3rd-Party Board Manager URLs
							</h2>
							<span className="text-arduino-text-muted text-xs">
								One-click presets automatically sync & refresh index
							</span>
						</div>

						<div className="flex flex-wrap gap-2">
							{presets.map((preset) => {
								const active = boardUrls.includes(preset.url);
								return (
									<button
										key={preset.id}
										type="button"
										onClick={() => togglePresetUrl(preset.url)}
										className={`rounded-full border px-2.5 py-1 text-xs transition-colors ${
											active
												? "border-[#00979C] bg-[#002a2c] text-[#00d4db]"
												: "border-[#333] bg-[#111] text-[#aaa] hover:border-[#555]"
										}`}
									>
										{active ? "✓ " : "+ "}
										{preset.name}
									</button>
								);
							})}
						</div>

						<div className="flex gap-2">
							<input
								className="oled-input flex-1 text-xs"
								onChange={(e) => setCustomUrl(e.target.value)}
								placeholder="Add custom package_*_index.json URL..."
								type="url"
								value={customUrl}
							/>
							<button
								type="button"
								className="oled-btn-primary px-3 py-1 text-xs"
								onClick={handleAddCustomUrl}
							>
								<Plus size={14} />
								Add
							</button>
						</div>

						{boardUrls.length > 0 && (
							<ul className="space-y-1 text-xs">
								{boardUrls.map((url) => (
									<li
										key={url}
										className="flex items-center justify-between rounded bg-[#0c0c0c] px-2 py-1 font-mono text-[#aaa]"
									>
										<span className="truncate pr-2">{url}</span>
										<button
											type="button"
											aria-label={`Remove ${url}`}
											className="text-red-400 hover:text-red-300"
											onClick={() =>
												saveBoardUrls(boardUrls.filter((u) => u !== url))
											}
										>
											<Trash2 size={13} />
										</button>
									</li>
								))}
							</ul>
						)}
					</div>
				) : null
			}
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
