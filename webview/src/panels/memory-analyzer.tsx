import { HardDrive, Layers, PieChart, RefreshCw, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type {
	MemoryAnalyzerHostMessage,
	MemoryComponentBreakdownDTO,
	MemorySectionDTO,
	MemorySymbolDTO,
} from "../../../src/webview/protocol";
import { vscode } from "../vscode";

function formatBytes(bytes: number): string {
	if (bytes < 1024) {
		return `${bytes} B`;
	}
	return `${(bytes / 1024).toFixed(1)} KB`;
}

function formatDelta(delta: number): string {
	if (delta === 0) {
		return "±0 B";
	}
	const sign = delta > 0 ? "+" : "-";
	return `${sign}${formatBytes(Math.abs(delta))}`;
}

export function MemoryAnalyzer() {
	const [sketchName, setSketchName] = useState("");
	const [fqbn, setFqbn] = useState("");
	const [sections, setSections] = useState<MemorySectionDTO[]>([]);
	const [components, setComponents] = useState<MemoryComponentBreakdownDTO[]>(
		[],
	);
	const [symbols, setSymbols] = useState<MemorySymbolDTO[]>([]);
	const [note, setNote] = useState<string | undefined>();
	const [tab, setTab] = useState<"components" | "symbols">("components");
	const [regionFilter, setRegionFilter] = useState<"all" | "flash" | "ram">(
		"all",
	);
	const [query, setQuery] = useState("");

	useEffect(() => {
		const handleMessage = (event: MessageEvent) => {
			const msg = event.data as MemoryAnalyzerHostMessage;
			if (msg?.type === "MEMORY_ANALYSIS_DATA") {
				setSketchName(msg.sketchName);
				setFqbn(msg.fqbn);
				setSections(msg.sections);
				setComponents(msg.components);
				setSymbols(msg.symbols);
				setNote(msg.note);
			}
		};
		window.addEventListener("message", handleMessage);
		vscode.postMessage({ type: "MEMORY_READY" });
		return () => window.removeEventListener("message", handleMessage);
	}, []);

	const filteredSymbols = useMemo(() => {
		const q = query.trim().toLowerCase();
		return symbols.filter((sym) => {
			if (regionFilter !== "all" && sym.region !== regionFilter) {
				return false;
			}
			if (!q) {
				return true;
			}
			return (
				sym.name.toLowerCase().includes(q) ||
				sym.owner.toLowerCase().includes(q) ||
				(sym.file?.toLowerCase().includes(q) ?? false)
			);
		});
	}, [query, regionFilter, symbols]);

	const filteredComponents = useMemo(() => {
		const q = query.trim().toLowerCase();
		if (!q) {
			return components;
		}
		return components.filter((c) => c.name.toLowerCase().includes(q));
	}, [components, query]);

	const totalComponentBytes = useMemo(
		() =>
			components.reduce((acc, c) => acc + c.flashBytes + c.ramBytes, 0) || 1,
		[components],
	);

	return (
		<div className="flex h-full flex-col gap-4 bg-black">
			{/* Header */}
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div>
					<h1 className="flex items-center gap-2 font-bold text-arduino-text text-xl">
						<PieChart className="text-[#00979C]" size={22} />
						Memory Analyzer {sketchName ? `— ${sketchName}` : ""}
					</h1>
					{fqbn && <p className="font-mono text-[#666] text-xs">{fqbn}</p>}
				</div>

				<button
					type="button"
					className="oled-btn px-3 py-1 text-xs"
					onClick={() => vscode.postMessage({ type: "MEMORY_REFRESH" })}
				>
					<RefreshCw size={14} />
					Refresh
				</button>
			</div>

			{/* Flash & RAM Gauge Cards */}
			{sections.length > 0 && (
				<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
					{sections.map((sec) => {
						const warn = sec.percent >= 80;
						return (
							<div key={sec.name} className="oled-card space-y-2 p-3">
								<div className="flex items-center justify-between text-xs">
									<span className="font-semibold text-white uppercase">
										{sec.name}
									</span>
									<span className="font-mono text-arduino-text-muted">
										{formatBytes(sec.size)} / {formatBytes(sec.maxSize)} (
										<span
											className={warn ? "text-amber-400" : "text-[#00d4db]"}
										>
											{sec.percent}%
										</span>
										)
										{sec.delta !== undefined && (
											<span
												className={`ml-2 ${
													sec.delta > 0
														? "text-amber-300"
														: sec.delta < 0
															? "text-emerald-400"
															: "text-[#666]"
												}`}
											>
												{formatDelta(sec.delta)}
											</span>
										)}
									</span>
								</div>
								<progress
									className="oled-progress"
									max={100}
									value={sec.percent}
								/>
							</div>
						);
					})}
				</div>
			)}

			{note && (
				<div className="rounded border border-amber-500/30 bg-amber-950/30 px-3 py-2 text-amber-200 text-xs">
					{note}
				</div>
			)}

			{/* Controls */}
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex rounded border border-arduino-border bg-[#111] p-0.5 text-xs">
					<button
						type="button"
						onClick={() => setTab("components")}
						className={`flex items-center gap-1 rounded px-3 py-1 ${
							tab === "components" ? "bg-[#333] text-white" : "text-[#888]"
						}`}
					>
						<Layers size={13} />
						By Library / Component ({components.length})
					</button>
					<button
						type="button"
						onClick={() => setTab("symbols")}
						className={`flex items-center gap-1 rounded px-3 py-1 ${
							tab === "symbols" ? "bg-[#333] text-white" : "text-[#888]"
						}`}
					>
						<HardDrive size={13} />
						Top Symbols ({symbols.length})
					</button>
				</div>

				<div className="flex items-center gap-2">
					{tab === "symbols" && (
						<select
							aria-label="Filter memory region"
							className="oled-input w-auto px-2 py-1 text-xs"
							onChange={(e) =>
								setRegionFilter(e.target.value as "all" | "flash" | "ram")
							}
							value={regionFilter}
						>
							<option value="all">Flash + RAM</option>
							<option value="flash">Flash only</option>
							<option value="ram">RAM only</option>
						</select>
					)}
					<div className="relative">
						<input
							className="oled-input py-1 pl-8 text-xs"
							onChange={(e) => setQuery(e.target.value)}
							placeholder="Filter..."
							type="text"
							value={query}
						/>
						<Search className="absolute top-2 left-2.5 text-[#555]" size={13} />
					</div>
				</div>
			</div>

			{/* Breakdown Table */}
			<div className="oled-card flex-1 overflow-y-auto p-3">
				{tab === "components" ? (
					<div className="space-y-2">
						{filteredComponents.map((comp) => {
							const share = Math.round(
								((comp.flashBytes + comp.ramBytes) / totalComponentBytes) * 100,
							);
							return (
								<div
									key={comp.name}
									className="space-y-1 rounded border border-[#1f1f1f] bg-[#0a0a0a] p-2.5 text-xs"
								>
									<div className="flex items-center justify-between">
										<span className="font-semibold text-white">
											{comp.name}
										</span>
										<span className="font-mono text-arduino-text-muted">
											Flash: {formatBytes(comp.flashBytes)} • RAM:{" "}
											{formatBytes(comp.ramBytes)} ({share}%)
										</span>
									</div>
									<div className="h-1.5 w-full overflow-hidden rounded bg-[#1a1a1a]">
										<div
											className="h-full bg-[#00979C]"
											style={{ width: `${Math.max(2, share)}%` }}
										/>
									</div>
								</div>
							);
						})}
					</div>
				) : (
					<table className="w-full text-left font-mono text-xs">
						<thead className="border-b border-[#222] text-[#777]">
							<tr>
								<th className="py-1.5 pr-2">Size</th>
								<th className="py-1.5 pr-2">Region</th>
								<th className="py-1.5 pr-2">Symbol</th>
								<th className="py-1.5">Owner / Source</th>
							</tr>
						</thead>
						<tbody className="divide-y divide-[#151515]">
							{filteredSymbols.map((sym) => (
								<tr
									key={`${sym.section}-${sym.name}-${sym.size}`}
									className="hover:bg-[#111]"
								>
									<td className="py-1.5 pr-2 text-[#00d4db]">
										{formatBytes(sym.size)}
									</td>
									<td className="py-1.5 pr-2 uppercase text-[#aaa]">
										{sym.region} ({sym.section})
									</td>
									<td className="max-w-xs truncate py-1.5 pr-2 text-white">
										{sym.name}
									</td>
									<td className="py-1.5 text-[#888]">
										{sym.file ? (
											<button
												type="button"
												className="text-left underline decoration-[#444] hover:text-white"
												onClick={() =>
													vscode.postMessage({
														file: sym.file as string,
														line: sym.line,
														type: "MEMORY_OPEN_LOCATION",
													})
												}
											>
												{sym.owner}
												{sym.line ? `:${sym.line}` : ""}
											</button>
										) : (
											sym.owner
										)}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				)}
			</div>
		</div>
	);
}
