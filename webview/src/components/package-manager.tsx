import { AlertCircle, RefreshCw, RotateCcw, Search, X } from "lucide-react";
import { type SubmitEvent, useEffect, useState } from "react";
import type {
	PackageErrorState,
	PackageProgressState,
} from "../../../src/webview/package-manager-state";
import { vscode } from "../vscode";

export interface PackageItem {
	availableVersions?: string[];
	id: string;
	name: string;
	version: string;
	description: string;
	installed?: boolean;
	installedVersion?: string;
	latestVersion?: string;
	metadata: Record<string, string>;
}

interface PersistedFilterState {
	filter?: "all" | "installed" | "updatable";
	query?: string;
}

export interface PackageManagerProps {
	canRetry?: boolean;
	emptyIcon: React.ReactNode;
	emptyMessage: string;
	error?: PackageErrorState | null;
	extraHeaderActions?: React.ReactNode;
	extraTopContent?: React.ReactNode;
	icon: React.ReactNode;
	installingId: string | null;
	loading: boolean;
	onDismissError?: () => void;
	onInstall: (id: string, isUpdate: boolean, version?: string) => void;
	onRefreshIndex?: () => void;
	onRetry?: () => void;
	onSearch: (query: string) => void;
	onUninstall: (id: string) => void;
	placeholder: string;
	progress?: PackageProgressState | null;
	refreshingIndex?: boolean;
	renderExtraCardActions?: (
		item: PackageItem,
		isBusy: boolean,
	) => React.ReactNode;
	results: PackageItem[];
	title: string;
	uninstallingId: string | null;
}

export function PackageManager({
	title,
	icon,
	placeholder,
	results,
	loading,
	installingId,
	uninstallingId,
	progress,
	error,
	canRetry,
	refreshingIndex,
	emptyIcon,
	emptyMessage,
	extraHeaderActions,
	extraTopContent,
	renderExtraCardActions,
	onSearch,
	onInstall,
	onUninstall,
	onDismissError,
	onRetry,
	onRefreshIndex,
}: PackageManagerProps) {
	const savedState =
		(vscode.getState() as PersistedFilterState | undefined) ?? {};
	const [query, setQuery] = useState(savedState.query ?? "");
	const [filter, setFilter] = useState<"all" | "installed" | "updatable">(
		savedState.filter ?? "all",
	);
	const [selectedVersions, setSelectedVersions] = useState<
		Record<string, string>
	>({});

	useEffect(() => {
		vscode.setState({ filter, query });
	}, [filter, query]);

	const handleSearch = (e: SubmitEvent) => {
		e.preventDefault();
		onSearch(query);
	};

	const isBusy =
		Boolean(installingId) ||
		Boolean(uninstallingId) ||
		Boolean(refreshingIndex);

	// Local filtering based on active states
	const filteredResults = results.filter((item) => {
		if (filter === "installed") {
			return item.installed;
		}
		if (filter === "updatable") {
			return (
				item.installed &&
				item.installedVersion &&
				item.latestVersion &&
				item.installedVersion !== item.latestVersion
			);
		}
		return true;
	});

	return (
		<div className="flex h-full flex-col bg-black">
			{/* Header */}
			<div className="mb-4 flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
				<h1 className="flex items-center gap-2 font-bold text-arduino-text text-xl">
					{icon}
					{title}
				</h1>

				<div className="flex flex-wrap items-center gap-2">
					{extraHeaderActions}
					{onRefreshIndex && (
						<button
							type="button"
							className="oled-btn px-3 py-1 text-xs disabled:cursor-not-allowed disabled:opacity-50"
							disabled={isBusy || loading}
							onClick={onRefreshIndex}
							title="Update package index"
						>
							<RefreshCw
								className={refreshingIndex ? "animate-spin" : ""}
								size={14}
							/>
							{refreshingIndex ? "Updating..." : "Refresh Index"}
						</button>
					)}

					{/* Filters */}
					<div className="flex rounded-md border border-arduino-border bg-[#111] p-1">
						<button
							type="button"
							onClick={() => setFilter("all")}
							className={`cursor-pointer rounded bg-transparent px-3 py-1 font-medium text-xs transition-colors ${
								filter === "all"
									? "bg-[#333] text-white"
									: "text-[#888] hover:text-[#bbb]"
							}`}
						>
							All
						</button>
						<button
							type="button"
							onClick={() => setFilter("installed")}
							className={`cursor-pointer rounded bg-transparent px-3 py-1 font-medium text-xs transition-colors ${
								filter === "installed"
									? "bg-[#333] text-white"
									: "text-[#888] hover:text-[#bbb]"
							}`}
						>
							Installed
						</button>
						<button
							type="button"
							onClick={() => setFilter("updatable")}
							className={`cursor-pointer rounded bg-transparent px-3 py-1 font-medium text-xs transition-colors ${
								filter === "updatable"
									? "bg-[#333] text-white"
									: "text-[#888] hover:text-[#bbb]"
							}`}
						>
							Updatable
						</button>
					</div>
				</div>
			</div>

			{/* Optional Drawer / Banner (e.g. Board Manager URLs) */}
			{extraTopContent}

			{/* Error Banner */}
			{error && (
				<div
					role="alert"
					className="mb-4 flex flex-col gap-3 rounded-xl border border-red-500/40 bg-red-950/40 p-3 text-red-200 text-sm sm:flex-row sm:items-center sm:justify-between"
				>
					<div className="flex items-start gap-2">
						<AlertCircle className="mt-0.5 shrink-0 text-red-400" size={18} />
						<p className="wrap-break-word leading-snug">{error.message}</p>
					</div>
					<div className="flex shrink-0 items-center gap-2">
						{canRetry && onRetry && (
							<button
								type="button"
								className="oled-btn border-red-500/40 bg-red-900/40 px-3 py-1 text-red-100 text-xs hover:bg-red-800/50"
								onClick={onRetry}
							>
								<RotateCcw size={13} />
								Retry
							</button>
						)}
						{onDismissError && (
							<button
								type="button"
								aria-label="Dismiss error"
								className="rounded p-1 text-red-300 transition-colors hover:bg-red-900/50 hover:text-white"
								onClick={onDismissError}
							>
								<X size={16} />
							</button>
						)}
					</div>
				</div>
			)}

			{/* Search Input */}
			<form className="relative mb-6" onSubmit={handleSearch}>
				<input
					className="oled-input pl-10"
					onChange={(e) => setQuery(e.target.value)}
					placeholder={placeholder}
					type="text"
					value={query}
				/>
				<Search className="absolute top-3 left-3 text-[#555555]" size={18} />
			</form>

			{/* Results */}
			<div className="flex-1 space-y-4 overflow-y-auto pr-2">
				{loading ? (
					<div
						role="status"
						aria-live="polite"
						className="animate-pulse text-center text-arduino-text-muted"
					>
						Searching...
					</div>
				) : filteredResults.length > 0 ? (
					filteredResults.map((item) => {
						const isUpdatable =
							item.installed && item.installedVersion && item.latestVersion
								? item.installedVersion !== item.latestVersion
								: false;
						const activeProgress =
							progress?.targetId === item.id ? progress : null;

						return (
							<div className="oled-card flex flex-col gap-3 p-4" key={item.id}>
								<div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
									<div className="flex-1 gap-y-2">
										<div className="flex items-center gap-2">
											<h3 className="font-semibold text-lg text-white">
												{item.name}
											</h3>

											{item.installed && (
												<span className="rounded-full border border-[#00979C] bg-[#002a2c] px-2 py-0.5 font-bold text-[#00979C] text-[10px] uppercase">
													Installed
												</span>
											)}
										</div>

										<div className="mb-1 font-mono text-[#444] text-[10px] leading-none tracking-widest uppercase">
											{item.id}
										</div>

										{item.version && (
											<div className="mb-2 w-max rounded-full border border-[#333] bg-[#111] px-2 py-0.5 font-mono text-[#aaa] text-[11px]">
												v{item.version}
											</div>
										)}

										<p className="my-2 border-l-2 border-[#222] pl-3 text-arduino-text-muted text-sm md:pl-4">
											{item.description}
										</p>

										<div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 font-medium text-[#666] text-xs">
											{Object.entries(item.metadata).map(([key, value]) => (
												<div key={key} className="flex gap-1">
													<span className="text-[#444]">{key}:</span>
													<span className="text-[#bbb]">{value}</span>
												</div>
											))}

											{item.installedVersion && item.latestVersion && (
												<>
													<div className="flex gap-1">
														<span className="text-[#444]">Installed:</span>
														<span className="text-[#00979C]">
															{item.installedVersion}
														</span>
													</div>
													<div className="flex gap-1">
														<span className="text-[#444]">Latest:</span>
														<span className="text-[#bbb]">
															{item.latestVersion}
														</span>
													</div>
												</>
											)}
										</div>
									</div>

									<div className="ml-4 flex min-w-max flex-wrap items-center gap-2 sm:self-center">
										{item.availableVersions &&
											item.availableVersions.length > 1 && (
												<select
													aria-label={`Select version for ${item.name}`}
													className="oled-input w-auto px-2 py-1 font-mono text-xs"
													disabled={isBusy}
													onChange={(e) =>
														setSelectedVersions((prev) => ({
															...prev,
															[item.id]: e.target.value,
														}))
													}
													value={
														selectedVersions[item.id] ??
														item.latestVersion ??
														item.availableVersions[0]
													}
												>
													{item.availableVersions.map((ver) => (
														<option key={ver} value={ver}>
															v{ver}
														</option>
													))}
												</select>
											)}
										{renderExtraCardActions?.(item, isBusy)}
										{item.installed && (
											<button
												type="button"
												className="oled-btn min-w-22.5 disabled:cursor-not-allowed disabled:opacity-50"
												disabled={isBusy}
												onClick={() => onUninstall(item.id)}
											>
												{uninstallingId === item.id ? (
													<div className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />
												) : (
													"Uninstall"
												)}
											</button>
										)}
										{(() => {
											const chosenVersion = selectedVersions[item.id];
											const wantsVersionSwitch = Boolean(
												chosenVersion &&
													item.installedVersion &&
													chosenVersion !== item.installedVersion,
											);
											const canClickInstall =
												!item.installed || isUpdatable || wantsVersionSwitch;
											let buttonLabel = "Install";
											if (wantsVersionSwitch) {
												buttonLabel = "Switch";
											} else if (isUpdatable) {
												buttonLabel = "Update";
											} else if (item.installed) {
												buttonLabel = "Installed";
											}
											return (
												<button
													type="button"
													className="oled-btn-primary min-w-22.5 disabled:cursor-not-allowed disabled:opacity-50"
													disabled={isBusy || !canClickInstall}
													onClick={() =>
														onInstall(item.id, isUpdatable, chosenVersion)
													}
												>
													{installingId === item.id ? (
														<div className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />
													) : (
														buttonLabel
													)}
												</button>
											);
										})()}
									</div>
								</div>

								{activeProgress && (
									<div
										role="status"
										aria-live="polite"
										className="space-y-1.5 border-t border-arduino-border pt-2"
									>
										<div className="flex items-center justify-between text-xs text-arduino-text-muted">
											<span className="truncate">
												{activeProgress.message || "Working..."}
											</span>
											{activeProgress.percent !== undefined && (
												<span className="ml-2 shrink-0 font-mono text-[#00979C]">
													{activeProgress.percent}%
												</span>
											)}
										</div>
										<progress
											aria-label={
												activeProgress.message || `Installing ${item.name}`
											}
											className="oled-progress"
											max={100}
											value={activeProgress.percent}
										/>
									</div>
								)}
							</div>
						);
					})
				) : (
					<div className="flex h-full flex-col items-center justify-center text-[#555555]">
						<div className="mb-4 opacity-20">{emptyIcon}</div>
						<p>{emptyMessage}</p>
					</div>
				)}
			</div>
		</div>
	);
}
