import {
	Bug,
	FileText,
	Plug,
	Plus,
	Power,
	RotateCcw,
	Send,
	Terminal,
	Trash2,
	X,
} from "lucide-react";
import {
	type FormEvent,
	type KeyboardEvent,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type {
	CrashFrameDTO,
	PlotterConnectionStatus,
	SerialStudioHostMessage,
} from "../../../src/webview/protocol";
import { vscode } from "../vscode";

const BAUD_RATES = [
	300, 1200, 2400, 4800, 9600, 19_200, 38_400, 57_600, 115_200, 230_400,
	460_800, 921_600,
];

interface StudioEntry {
	bytes: number[];
	direction: "rx" | "tx";
	id: number;
	text: string;
	timestamp: number;
}

interface CrashTraceCard {
	frames: CrashFrameDTO[];
	id: number;
	rawLine: string;
}

interface SavedStudioState {
	macros?: string[];
}

function bytesToHex(bytes: number[]): string {
	return bytes
		.map((b) => b.toString(16).toUpperCase().padStart(2, "0"))
		.join(" ");
}

export function SerialStudio() {
	const saved = (vscode.getState() as SavedStudioState | undefined) ?? {};
	const [status, setStatus] = useState<PlotterConnectionStatus>("disconnected");
	const [portAddress, setPortAddress] = useState<string | undefined>();
	const [baudRate, setBaudRate] = useState<number>(115_200);
	const [lineEnding, setLineEnding] = useState<string>("nl");
	const [autoReconnect, setAutoReconnect] = useState(true);
	const [loggingPath, setLoggingPath] = useState<string | undefined>();
	const [viewMode, setViewMode] = useState<"ascii" | "hex" | "split">("ascii");
	const [showTimestamps, setShowTimestamps] = useState(true);
	const [autoScroll, setAutoScroll] = useState(true);
	const [filterRegex, setFilterRegex] = useState("");
	const [entries, setEntries] = useState<StudioEntry[]>([]);
	const [crashTraces, setCrashTraces] = useState<CrashTraceCard[]>([]);
	const [txValue, setTxValue] = useState("");
	const [history, setHistory] = useState<string[]>([]);
	const [historyIdx, setHistoryIdx] = useState(-1);
	const [macros, setMacros] = useState<string[]>(
		saved.macros ?? ["AT", "HELP", "STATUS"],
	);
	const [newMacro, setNewMacro] = useState("");

	const seqRef = useRef(0);
	const logEndRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		vscode.setState({ macros });
	}, [macros]);

	useEffect(() => {
		const handleMessage = (event: MessageEvent) => {
			const msg = event.data as SerialStudioHostMessage;
			if (!msg || typeof msg.type !== "string") {
				return;
			}
			if (msg.type === "STUDIO_STATE") {
				setStatus(msg.status);
				setPortAddress(msg.portAddress);
				if (msg.baudRate) {
					setBaudRate(msg.baudRate);
				}
				setLineEnding(msg.lineEnding);
				setAutoReconnect(msg.autoReconnect);
				setLoggingPath(msg.loggingPath);
			} else if (msg.type === "STUDIO_RX") {
				const id = ++seqRef.current;
				setEntries((prev) => {
					const next = [
						...prev,
						{
							id,
							direction: "rx" as const,
							text: msg.data,
							bytes: msg.bytes,
							timestamp: msg.timestamp,
						},
					];
					return next.length > 1500 ? next.slice(next.length - 1500) : next;
				});
			} else if (msg.type === "STUDIO_CRASH_DECODED") {
				const id = ++seqRef.current;
				setCrashTraces((prev) => [
					{ id, rawLine: msg.rawLine, frames: msg.frames },
					...prev.slice(0, 9),
				]);
			}
		};

		window.addEventListener("message", handleMessage);
		vscode.postMessage({ type: "STUDIO_READY" });
		return () => window.removeEventListener("message", handleMessage);
	}, []);

	const entryCount = entries.length;
	useEffect(() => {
		if (autoScroll && entryCount > 0) {
			logEndRef.current?.scrollIntoView({ behavior: "auto" });
		}
	}, [autoScroll, entryCount]);

	const compiledFilter = useMemo(() => {
		if (!filterRegex.trim()) {
			return null;
		}
		try {
			return new RegExp(filterRegex, "i");
		} catch {
			return null;
		}
	}, [filterRegex]);

	const visibleEntries = useMemo(() => {
		if (!compiledFilter) {
			return entries;
		}
		return entries.filter((e) => compiledFilter.test(e.text));
	}, [compiledFilter, entries]);

	const sendCommand = (text: string) => {
		if (!text) {
			return;
		}
		vscode.postMessage({ data: text, lineEnding, type: "STUDIO_SEND" });
		const id = ++seqRef.current;
		setEntries((prev) => [
			...prev,
			{
				id,
				direction: "tx",
				text,
				bytes: Array.from(new TextEncoder().encode(text)),
				timestamp: Date.now(),
			},
		]);
		setHistory((prev) =>
			[text, ...prev.filter((h) => h !== text)].slice(0, 50),
		);
		setHistoryIdx(-1);
	};

	const handleSubmitTx = (e: FormEvent) => {
		e.preventDefault();
		if (!txValue) {
			return;
		}
		sendCommand(txValue);
		setTxValue("");
	};

	const handleTxKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
		if (e.key === "ArrowUp" && history.length > 0) {
			e.preventDefault();
			const nextIdx = Math.min(history.length - 1, historyIdx + 1);
			setHistoryIdx(nextIdx);
			setTxValue(history[nextIdx] ?? "");
		} else if (e.key === "ArrowDown") {
			e.preventDefault();
			if (historyIdx <= 0) {
				setHistoryIdx(-1);
				setTxValue("");
			} else {
				const nextIdx = historyIdx - 1;
				setHistoryIdx(nextIdx);
				setTxValue(history[nextIdx] ?? "");
			}
		}
	};

	const handleAddMacro = () => {
		const trimmed = newMacro.trim();
		if (!trimmed || macros.includes(trimmed)) {
			return;
		}
		setMacros((prev) => [...prev, trimmed]);
		setNewMacro("");
	};

	const isConnected = status === "connected";

	return (
		<div className="flex h-full flex-col gap-3 bg-black">
			{/* Top Toolbar */}
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex flex-wrap items-center gap-2">
					<h1 className="flex items-center gap-2 font-bold text-arduino-text text-xl">
						<Terminal className="text-[#00979C]" size={22} />
						Serial Studio
					</h1>
					<span
						className={`rounded-full border px-2.5 py-0.5 font-mono text-xs ${
							isConnected
								? "border-emerald-500/40 bg-emerald-950/50 text-emerald-300"
								: "border-zinc-700 bg-zinc-900 text-zinc-400"
						}`}
					>
						{status}
						{portAddress ? ` • ${portAddress}` : ""}
					</span>
				</div>

				<div className="flex flex-wrap items-center gap-2">
					<select
						aria-label="Baud rate"
						className="oled-input w-auto px-2 py-1 font-mono text-xs"
						onChange={(e) => {
							const rate = Number(e.target.value);
							setBaudRate(rate);
							vscode.postMessage({ baudRate: rate, type: "STUDIO_SET_BAUD" });
						}}
						value={baudRate}
					>
						{BAUD_RATES.map((rate) => (
							<option key={rate} value={rate}>
								{rate} baud
							</option>
						))}
					</select>

					<button
						className="oled-btn px-2.5 py-1 text-xs"
						onClick={() =>
							vscode.postMessage({
								type: isConnected ? "STUDIO_DISCONNECT" : "STUDIO_CONNECT",
							})
						}
						type="button"
					>
						{isConnected ? <Power size={14} /> : <Plug size={14} />}
						{isConnected ? "Disconnect" : "Connect"}
					</button>

					<button
						className="oled-btn px-2.5 py-1 text-xs disabled:opacity-50"
						disabled={!isConnected}
						onClick={() => vscode.postMessage({ type: "STUDIO_RESET_BOARD" })}
						title="Pulse DTR/RTS to hardware-reset the board"
						type="button"
					>
						<RotateCcw size={14} />
						Reset
					</button>

					<button
						className={`oled-btn px-2.5 py-1 text-xs ${loggingPath ? "border-[#00979C] text-[#00d4db]" : ""}`}
						onClick={() => vscode.postMessage({ type: "STUDIO_TOGGLE_LOG" })}
						title={
							loggingPath ? `Logging to ${loggingPath}` : "Log session to file"
						}
						type="button"
					>
						<FileText size={14} />
						{loggingPath ? "Stop Log" : "Log"}
					</button>

					<button
						className="oled-btn px-2.5 py-1 text-xs"
						onClick={() => {
							setEntries([]);
							setCrashTraces([]);
						}}
						type="button"
					>
						<Trash2 size={14} />
						Clear
					</button>
				</div>
			</div>

			{/* Filter & Display Options */}
			<div className="flex flex-wrap items-center gap-3 text-xs">
				<input
					className="oled-input max-w-xs flex-1 py-1 font-mono text-xs"
					onChange={(e) => setFilterRegex(e.target.value)}
					placeholder="Filter regex (e.g., ERROR|WARN|temp)..."
					type="text"
					value={filterRegex}
				/>

				<div className="flex rounded border border-arduino-border bg-[#111] p-0.5">
					{(["ascii", "hex", "split"] as const).map((mode) => (
						<button
							key={mode}
							type="button"
							onClick={() => setViewMode(mode)}
							className={`rounded px-2 py-0.5 uppercase ${
								viewMode === mode ? "bg-[#333] text-white" : "text-[#888]"
							}`}
						>
							{mode}
						</button>
					))}
				</div>

				<label className="flex items-center gap-1 text-arduino-text-muted">
					<input
						checked={showTimestamps}
						onChange={(e) => setShowTimestamps(e.target.checked)}
						type="checkbox"
					/>
					Timestamps
				</label>

				<label className="flex items-center gap-1 text-arduino-text-muted">
					<input
						checked={autoScroll}
						onChange={(e) => setAutoScroll(e.target.checked)}
						type="checkbox"
					/>
					Auto-scroll
				</label>

				<label className="flex items-center gap-1 text-arduino-text-muted">
					<input
						checked={autoReconnect}
						onChange={(e) => {
							setAutoReconnect(e.target.checked);
							vscode.postMessage({
								enabled: e.target.checked,
								type: "STUDIO_SET_AUTO_RECONNECT",
							});
						}}
						type="checkbox"
					/>
					Auto-reconnect
				</label>
			</div>

			{/* Decoded Crash Backtrace Cards */}
			{crashTraces.length > 0 && (
				<div className="space-y-2 rounded-lg border border-red-500/40 bg-red-950/30 p-3">
					<div className="flex items-center gap-2 font-semibold text-red-300 text-xs">
						<Bug size={14} />
						Decoded Exception Backtrace (click any frame to jump to source)
					</div>
					{crashTraces[0].frames.map((frame, idx) => (
						<button
							key={`${frame.address}-${frame.file}-${frame.line}`}
							type="button"
							onClick={() =>
								vscode.postMessage({
									file: frame.file,
									line: frame.line,
									type: "STUDIO_OPEN_LOCATION",
								})
							}
							className="flex w-full items-center justify-between rounded bg-black/50 px-2 py-1 text-left font-mono text-xs hover:bg-red-900/30"
						>
							<span className="text-red-200">
								#{idx} {frame.fn}
							</span>
							<span className="text-[#aaa]">
								{frame.file}:{frame.line}
							</span>
						</button>
					))}
				</div>
			)}

			{/* Console Output */}
			<div className="oled-card flex-1 overflow-y-auto p-3 font-mono text-xs leading-relaxed">
				{visibleEntries.length === 0 ? (
					<div className="flex h-full items-center justify-center text-[#555]">
						Waiting for serial output...
					</div>
				) : (
					visibleEntries.map((entry) => {
						const ts = new Date(entry.timestamp).toLocaleTimeString();
						return (
							<div
								key={entry.id}
								className={`whitespace-pre-wrap break-all ${
									entry.direction === "tx" ? "text-[#00d4db]" : "text-zinc-200"
								}`}
							>
								{showTimestamps && (
									<span className="mr-2 text-[#555]">[{ts}]</span>
								)}
								{entry.direction === "tx" && (
									<span className="mr-1 font-bold text-[#00979C]">&gt;</span>
								)}
								{(viewMode === "ascii" || viewMode === "split") && (
									<span>{entry.text}</span>
								)}
								{viewMode === "split" && (
									<span className="ml-3 text-[#777]">
										| {bytesToHex(entry.bytes)}
									</span>
								)}
								{viewMode === "hex" && (
									<span className="text-amber-300">
										{bytesToHex(entry.bytes)}
									</span>
								)}
							</div>
						);
					})
				)}
				<div ref={logEndRef} />
			</div>

			{/* Quick Macros */}
			<div className="flex flex-wrap items-center gap-1.5">
				{macros.map((macro) => (
					<div
						key={macro}
						className="flex items-center rounded border border-[#333] bg-[#111] text-xs"
					>
						<button
							type="button"
							disabled={!isConnected}
							onClick={() => sendCommand(macro)}
							className="px-2 py-0.5 font-mono text-[#ccc] hover:text-white disabled:opacity-40"
						>
							{macro}
						</button>
						<button
							type="button"
							aria-label={`Remove macro ${macro}`}
							onClick={() =>
								setMacros((prev) => prev.filter((m) => m !== macro))
							}
							className="pr-1.5 text-[#666] hover:text-red-400"
						>
							<X size={11} />
						</button>
					</div>
				))}
				<div className="flex items-center gap-1">
					<input
						className="oled-input w-28 px-2 py-0.5 font-mono text-xs"
						onChange={(e) => setNewMacro(e.target.value)}
						placeholder="+ macro"
						type="text"
						value={newMacro}
					/>
					<button
						type="button"
						className="oled-btn px-1.5 py-0.5 text-xs"
						onClick={handleAddMacro}
					>
						<Plus size={12} />
					</button>
				</div>
			</div>

			{/* Line-Buffered TX Input */}
			<form className="flex gap-2" onSubmit={handleSubmitTx}>
				<input
					className="oled-input flex-1 font-mono text-xs"
					disabled={!isConnected}
					onChange={(e) => setTxValue(e.target.value)}
					onKeyDown={handleTxKeyDown}
					placeholder="Type command and press Enter (Up/Down for history)..."
					type="text"
					value={txValue}
				/>
				<select
					aria-label="Line ending"
					className="oled-input w-auto px-2 py-1 font-mono text-xs"
					onChange={(e) => setLineEnding(e.target.value)}
					value={lineEnding}
				>
					<option value="none">No LE</option>
					<option value="nl">LF (\n)</option>
					<option value="cr">CR (\r)</option>
					<option value="nlcr">CRLF (\r\n)</option>
				</select>
				<button
					className="oled-btn-primary px-3 py-1 text-xs disabled:opacity-50"
					disabled={!isConnected || !txValue}
					type="submit"
				>
					<Send size={14} />
					Send
				</button>
			</form>
		</div>
	);
}
