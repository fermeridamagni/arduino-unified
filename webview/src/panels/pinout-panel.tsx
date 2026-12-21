import {
	AlertTriangle,
	Cpu,
	FileCode,
	Info,
	RefreshCw,
	Search,
	ShieldAlert,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type {
	BoardPinoutHostMessage,
	PinDefinitionDTO,
	PinWarningDTO,
} from "../../../src/webview/protocol";
import { vscode } from "../vscode";

export function PinoutPanel() {
	const [boardName, setBoardName] = useState("");
	const [fqbn, setFqbn] = useState("");
	const [logicVoltage, setLogicVoltage] = useState("");
	const [pins, setPins] = useState<PinDefinitionDTO[]>([]);
	const [warnings, setWarnings] = useState<PinWarningDTO[]>([]);
	const [variantHeaderPath, setVariantHeaderPath] = useState<
		string | undefined
	>();
	const [roleFilter, setRoleFilter] = useState("all");
	const [query, setQuery] = useState("");

	useEffect(() => {
		const handleMessage = (event: MessageEvent) => {
			const msg = event.data as BoardPinoutHostMessage;
			if (msg?.type === "PINOUT_DATA") {
				setBoardName(msg.boardName);
				setFqbn(msg.fqbn);
				setLogicVoltage(msg.logicVoltage);
				setPins(msg.pins);
				setWarnings(msg.warnings);
				setVariantHeaderPath(msg.variantHeaderPath);
			}
		};
		window.addEventListener("message", handleMessage);
		vscode.postMessage({ type: "PINOUT_READY" });
		return () => window.removeEventListener("message", handleMessage);
	}, []);

	const roles = useMemo(
		() => ["all", ...new Set(pins.map((p) => p.role))],
		[pins],
	);

	const filteredPins = useMemo(() => {
		const q = query.trim().toLowerCase();
		return pins.filter((pin) => {
			if (roleFilter !== "all" && pin.role !== roleFilter) {
				return false;
			}
			if (!q) {
				return true;
			}
			return (
				pin.name.toLowerCase().includes(q) ||
				pin.value.toLowerCase().includes(q) ||
				pin.role.toLowerCase().includes(q)
			);
		});
	}, [pins, query, roleFilter]);

	return (
		<div className="flex h-full flex-col gap-4 bg-black">
			{/* Header */}
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div>
					<h1 className="flex items-center gap-2 font-bold text-arduino-text text-xl">
						<Cpu className="text-[#00979C]" size={22} />
						{boardName || "Board Pinout & Reference"}
					</h1>
					<p className="font-mono text-[#777] text-xs">
						{fqbn} {logicVoltage ? `• Logic: ${logicVoltage}` : ""}
					</p>
				</div>

				<div className="flex items-center gap-2">
					{variantHeaderPath && (
						<button
							type="button"
							className="oled-btn px-3 py-1 text-xs"
							onClick={() =>
								vscode.postMessage({
									filePath: variantHeaderPath,
									type: "PINOUT_OPEN_HEADER",
								})
							}
						>
							<FileCode size={14} />
							Open pins_arduino.h
						</button>
					)}
					<button
						type="button"
						className="oled-btn px-3 py-1 text-xs"
						onClick={() => vscode.postMessage({ type: "PINOUT_REFRESH" })}
					>
						<RefreshCw size={14} />
						Refresh
					</button>
				</div>
			</div>

			{/* Hardware Warnings */}
			{warnings.length > 0 && (
				<div className="space-y-2">
					{warnings.map((w) => {
						const style =
							w.severity === "error"
								? "border-red-500/40 bg-red-950/30 text-red-200"
								: w.severity === "warning"
									? "border-amber-500/40 bg-amber-950/30 text-amber-200"
									: "border-[#00979C]/40 bg-[#002a2c]/40 text-[#9be7ea]";
						return (
							<div
								key={`${w.pins}-${w.text}`}
								className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${style}`}
							>
								{w.severity === "error" ? (
									<ShieldAlert className="mt-0.5 shrink-0" size={14} />
								) : w.severity === "warning" ? (
									<AlertTriangle className="mt-0.5 shrink-0" size={14} />
								) : (
									<Info className="mt-0.5 shrink-0" size={14} />
								)}
								<div>
									<span className="font-mono font-semibold">{w.pins}:</span>{" "}
									{w.text}
								</div>
							</div>
						);
					})}
				</div>
			)}

			{/* Search & Role Filters */}
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex flex-wrap gap-1.5">
					{roles.map((role) => (
						<button
							key={role}
							type="button"
							onClick={() => setRoleFilter(role)}
							className={`rounded-full border px-2.5 py-0.5 text-xs ${
								roleFilter === role
									? "border-[#00979C] bg-[#002a2c] text-[#00d4db]"
									: "border-[#333] bg-[#111] text-[#888]"
							}`}
						>
							{role}
						</button>
					))}
				</div>

				<div className="relative">
					<input
						className="oled-input py-1 pl-8 text-xs"
						onChange={(e) => setQuery(e.target.value)}
						placeholder="Search pins (SDA, MOSI, A0)..."
						type="text"
						value={query}
					/>
					<Search className="absolute top-2 left-2.5 text-[#555]" size={13} />
				</div>
			</div>

			{/* Pin Table */}
			<div className="oled-card flex-1 overflow-y-auto p-3">
				{filteredPins.length === 0 ? (
					<div className="flex h-full items-center justify-center text-[#555] text-xs">
						No variant pin definitions parsed for this board.
					</div>
				) : (
					<div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
						{filteredPins.map((pin) => (
							<div
								key={pin.name}
								className="flex items-center justify-between rounded border border-[#1f1f1f] bg-[#0a0a0a] px-3 py-2 font-mono text-xs"
							>
								<div>
									<div className="font-semibold text-white">{pin.name}</div>
									<div className="text-[#666] text-[10px] uppercase">
										{pin.role}
									</div>
								</div>
								<span className="rounded bg-[#161616] px-2 py-0.5 text-[#00d4db]">
									{pin.value}
								</span>
							</div>
						))}
					</div>
				)}
			</div>
		</div>
	);
}
