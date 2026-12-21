import {
	Activity,
	Download,
	Eye,
	EyeOff,
	Pause,
	Play,
	Send,
	Trash2,
} from "lucide-react";
import {
	type FormEvent,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import type { AlignedData } from "uplot";
import uPlot from "uplot";
import UplotReact from "uplot-react";
import "uplot/dist/uPlot.min.css";
import {
	parsePlotterLine,
	SerialLineBuffer,
} from "../../../src/monitor/plotter-parser";
import type {
	PlotterConnectionStatus,
	SerialPlotterHostMessage,
} from "../../../src/webview/protocol";
import { vscode } from "../vscode";

const SERIES_COLORS = [
	"#00979C",
	"#FF5722",
	"#4CAF50",
	"#E040FB",
	"#FFEB3B",
	"#29B6F6",
	"#FF9800",
	"#EC407A",
];

interface ConnectionInfo {
	baudRate?: number;
	message?: string;
	portAddress?: string;
	status: PlotterConnectionStatus;
}

const STATUS_BADGE_STYLES: Record<PlotterConnectionStatus, string> = {
	connected: "border-emerald-500/40 bg-emerald-950/50 text-emerald-300",
	connecting: "border-amber-500/40 bg-amber-950/50 text-amber-300",
	disconnected: "border-zinc-700 bg-zinc-900 text-zinc-400",
	error: "border-red-500/40 bg-red-950/50 text-red-300",
	paused: "border-amber-500/40 bg-amber-950/50 text-amber-300",
};

function formatConnectionLabel(info: ConnectionInfo): string {
	switch (info.status) {
		case "connected":
			return info.portAddress
				? `Connected • ${info.portAddress}${info.baudRate ? ` @ ${info.baudRate}` : ""}`
				: "Connected";
		case "connecting":
			return info.message ?? "Connecting...";
		case "paused":
			return info.message ?? "Paused for upload";
		case "error":
			return info.message ? `Error: ${info.message}` : "Connection error";
		default:
			return info.message ?? "Disconnected";
	}
}

export function SerialPlotter() {
	const [isPaused, setIsPaused] = useState(false);
	const [seriesNames, setSeriesNames] = useState<string[]>(["Time"]);
	const [hiddenChannels, setHiddenChannels] = useState<Record<number, boolean>>(
		{},
	);
	const [windowSize, setWindowSize] = useState(500);
	const [yLockEnabled, setYLockEnabled] = useState(false);
	const [yMin, setYMin] = useState("0");
	const [yMax, setYMax] = useState("1024");
	const [txInput, setTxInput] = useState("");
	const [connection, setConnection] = useState<ConnectionInfo>({
		status: "disconnected",
	});
	const [plotSize, setPlotSize] = useState({ height: 320, width: 640 });

	// Data for uPlot: [ [x1, x2...], [y11, y12...], [y21, y22...], ... ]
	const [data, setData] = useState<number[][]>([[]]);

	const containerRef = useRef<HTMLDivElement | null>(null);
	const dataRef = useRef<number[][]>([[]]);
	const seriesNamesRef = useRef<string[]>(["Time"]);
	const lineBufferRef = useRef(new SerialLineBuffer());
	const windowSizeRef = useRef(500);
	const isPausedRef = useRef(false);
	const animationFrameRef = useRef<number | null>(null);

	useEffect(() => {
		isPausedRef.current = isPaused;
	}, [isPaused]);

	useEffect(() => {
		windowSizeRef.current = windowSize;
	}, [windowSize]);

	useEffect(() => {
		const el = containerRef.current;
		if (!el || typeof ResizeObserver === "undefined") {
			return;
		}
		const observer = new ResizeObserver((entries) => {
			const rect = entries[0]?.contentRect;
			if (!rect) {
				return;
			}
			const width = Math.max(240, Math.floor(rect.width - 16));
			const height = Math.max(180, Math.floor(rect.height - 48));
			setPlotSize({ height, width });
		});
		observer.observe(el);
		return () => observer.disconnect();
	}, []);

	useEffect(() => {
		return () => {
			if (animationFrameRef.current !== null) {
				cancelAnimationFrame(animationFrameRef.current);
			}
		};
	}, []);

	const scheduleUpdate = useCallback(() => {
		if (animationFrameRef.current !== null) {
			return;
		}
		animationFrameRef.current = requestAnimationFrame(() => {
			animationFrameRef.current = null;
			setData([...dataRef.current]);
		});
	}, []);

	const processCompleteLine = useCallback(
		(line: string) => {
			const samples = parsePlotterLine(line);
			if (samples.length === 0) {
				return;
			}

			const currentData = [...dataRef.current];
			const nextNames = [...seriesNamesRef.current];
			let namesChanged = false;
			const now = Date.now() / 1000;
			const existingRows = currentData[0].length;

			// Ensure series slots exist and apply any parsed `label:value` names
			for (let i = 0; i < samples.length; i++) {
				const seriesIdx = i + 1;
				if (seriesIdx >= currentData.length) {
					currentData.push(new Array<number>(existingRows).fill(Number.NaN));
					nextNames.push(samples[i].label ?? `Value ${seriesIdx}`);
					namesChanged = true;
				} else if (
					samples[i].label &&
					nextNames[seriesIdx] !== samples[i].label
				) {
					nextNames[seriesIdx] = samples[i].label as string;
					namesChanged = true;
				}
			}

			currentData[0].push(now);
			for (let seriesIdx = 1; seriesIdx < currentData.length; seriesIdx++) {
				const sample = samples[seriesIdx - 1];
				currentData[seriesIdx].push(sample ? sample.value : Number.NaN);
			}

			const maxPts = windowSizeRef.current;
			while (currentData[0].length > maxPts) {
				for (const series of currentData) {
					series.shift();
				}
			}

			dataRef.current = currentData;
			if (namesChanged) {
				seriesNamesRef.current = nextNames;
				setSeriesNames(nextNames);
			}
			scheduleUpdate();
		},
		[scheduleUpdate],
	);

	useEffect(() => {
		const handleMessage = (event: MessageEvent) => {
			const message = event.data as SerialPlotterHostMessage;
			if (!message || typeof message.type !== "string") {
				return;
			}
			if (message.type === "SERIAL_DATA") {
				if (isPausedRef.current) {
					return;
				}
				const lines = lineBufferRef.current.push(message.data);
				for (const line of lines) {
					processCompleteLine(line);
				}
			} else if (message.type === "SERIAL_STATE") {
				setConnection({
					baudRate: message.baudRate,
					message: message.message,
					portAddress: message.portAddress,
					status: message.status,
				});
			}
		};

		window.addEventListener("message", handleMessage);
		vscode.postMessage({ type: "SERIAL_PLOTTER_READY" });
		return () => window.removeEventListener("message", handleMessage);
	}, [processCompleteLine]);

	const handleClear = () => {
		if (animationFrameRef.current !== null) {
			cancelAnimationFrame(animationFrameRef.current);
			animationFrameRef.current = null;
		}
		lineBufferRef.current.clear();
		const emptyData: number[][] = new Array(seriesNamesRef.current.length)
			.fill(0)
			.map(() => []);
		dataRef.current = emptyData;
		setData(emptyData);
	};

	const handleExport = () => {
		const current = dataRef.current;
		const rowCount = current[0]?.length ?? 0;
		if (rowCount === 0) {
			return;
		}
		const header = seriesNames.join(",");
		const rows: string[] = [header];
		for (let i = 0; i < rowCount; i++) {
			const values = current.map((col, idx) => {
				const v = col[i];
				if (v === undefined || Number.isNaN(v)) {
					return "";
				}
				return idx === 0 ? new Date(v * 1000).toISOString() : String(v);
			});
			rows.push(values.join(","));
		}
		vscode.postMessage({ csv: rows.join("\n"), type: "SERIAL_EXPORT_CSV" });
	};

	const handleSendTx = (e: FormEvent) => {
		e.preventDefault();
		if (!txInput.trim()) {
			return;
		}
		vscode.postMessage({ data: txInput, type: "SERIAL_SEND" });
		setTxInput("");
	};

	const parsedYMin = Number.parseFloat(yMin);
	const parsedYMax = Number.parseFloat(yMax);
	const yScaleRange: uPlot.Range.MinMax | undefined =
		yLockEnabled &&
		!Number.isNaN(parsedYMin) &&
		!Number.isNaN(parsedYMax) &&
		parsedYMax > parsedYMin
			? [parsedYMin, parsedYMax]
			: undefined;

	const options: uPlot.Options = {
		width: plotSize.width,
		height: plotSize.height,
		title: "",
		tzDate: (ts) => uPlot.tzDate(new Date(ts * 1e3), "UTC"),
		series: seriesNames.map((name, i) => {
			if (i === 0) {
				return {
					label: "Time",
					value: (_u, v) =>
						v == null ? "--" : new Date(v * 1000).toLocaleTimeString(),
				};
			}

			return {
				label: name,
				show: !hiddenChannels[i],
				stroke: SERIES_COLORS[(i - 1) % SERIES_COLORS.length],
				width: 2,
			};
		}),
		axes: [
			{
				stroke: "#888888",
				grid: { stroke: "#222222", width: 1 },
			},
			{
				stroke: "#888888",
				grid: { stroke: "#222222", width: 1 },
			},
		],
		scales: {
			x: { time: false },
			y: yScaleRange ? { auto: false, range: yScaleRange } : { auto: true },
		},
	};

	return (
		<div className="flex h-full flex-col gap-3 bg-black">
			{/* Header & Controls */}
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex flex-wrap items-center gap-3">
					<h1 className="flex items-center gap-2 font-bold text-arduino-text text-xl">
						<Activity className="text-[#00979C]" size={24} />
						Serial Plotter
					</h1>
					<span
						role="status"
						aria-live="polite"
						className={`rounded-full border px-2.5 py-0.5 font-mono text-xs ${STATUS_BADGE_STYLES[connection.status]}`}
					>
						{formatConnectionLabel(connection)}
					</span>
				</div>

				<div className="flex flex-wrap items-center gap-2">
					<select
						aria-label="Sample window size"
						className="oled-input w-auto px-2 py-1 font-mono text-xs"
						onChange={(e) => setWindowSize(Number(e.target.value))}
						value={windowSize}
					>
						<option value={100}>100 pts</option>
						<option value={500}>500 pts</option>
						<option value={1000}>1000 pts</option>
						<option value={2000}>2000 pts</option>
					</select>

					<label className="flex items-center gap-1 text-arduino-text-muted text-xs">
						<input
							checked={yLockEnabled}
							onChange={(e) => setYLockEnabled(e.target.checked)}
							type="checkbox"
						/>
						Lock Y
					</label>

					{yLockEnabled && (
						<div className="flex items-center gap-1">
							<input
								aria-label="Y min"
								className="oled-input w-16 px-1.5 py-0.5 font-mono text-xs"
								onChange={(e) => setYMin(e.target.value)}
								type="number"
								value={yMin}
							/>
							<span className="text-[#666] text-xs">..</span>
							<input
								aria-label="Y max"
								className="oled-input w-16 px-1.5 py-0.5 font-mono text-xs"
								onChange={(e) => setYMax(e.target.value)}
								type="number"
								value={yMax}
							/>
						</div>
					)}

					<button
						className="oled-btn"
						onClick={() => setIsPaused(!isPaused)}
						type="button"
					>
						{isPaused ? <Play size={16} /> : <Pause size={16} />}
						{isPaused ? "Resume" : "Pause"}
					</button>

					<button className="oled-btn" onClick={handleClear} type="button">
						<Trash2 size={16} />
						Clear
					</button>

					<button
						className="oled-btn disabled:cursor-not-allowed disabled:opacity-50"
						disabled={data[0].length === 0}
						onClick={handleExport}
						type="button"
					>
						<Download size={16} />
						Export
					</button>
				</div>
			</div>

			{/* Channel Visibility Pills */}
			{seriesNames.length > 1 && (
				<div className="flex flex-wrap gap-2">
					{seriesNames.slice(1).map((name, idx) => {
						const seriesIndex = idx + 1;
						const hidden = Boolean(hiddenChannels[seriesIndex]);
						const color = SERIES_COLORS[idx % SERIES_COLORS.length];
						return (
							<button
								key={`${seriesIndex}-${name}`}
								type="button"
								onClick={() =>
									setHiddenChannels((prev) => ({
										...prev,
										[seriesIndex]: !prev[seriesIndex],
									}))
								}
								className={`flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-xs transition-opacity ${
									hidden ? "border-[#222] opacity-40" : "border-[#333]"
								}`}
							>
								<span
									className="h-2 w-2 rounded-full"
									style={{ backgroundColor: color }}
								/>
								<span>{name}</span>
								{hidden ? <EyeOff size={12} /> : <Eye size={12} />}
							</button>
						);
					})}
				</div>
			)}

			{/* Plot Area */}
			<div
				ref={containerRef}
				className="oled-card relative flex flex-1 items-center justify-center overflow-hidden p-2"
			>
				<style>
					{`
            .u-legend { color: #e0e0e0; }
            .u-time { padding-bottom: 5px; }
            .uplot { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace !important; }
          `}
				</style>
				{data[0].length > 0 ? (
					<UplotReact
						data={data as unknown as AlignedData}
						options={options}
						target={document.createElement("div")}
					/>
				) : (
					<div className="flex flex-col items-center text-[#555555]">
						<Activity className="mb-4 opacity-20" size={48} />
						<p>Waiting for serial data...</p>
						<p className="mt-2 text-xs">
							Supports labeled (<code>temp:24.5, hum:60</code>) and CSV/space
							numeric lines.
						</p>
					</div>
				)}
			</div>

			{/* Inline TX Command Bar */}
			<form className="flex gap-2" onSubmit={handleSendTx}>
				<input
					className="oled-input flex-1 font-mono text-xs"
					disabled={connection.status !== "connected"}
					onChange={(e) => setTxInput(e.target.value)}
					placeholder="Send command to board while plotting..."
					type="text"
					value={txInput}
				/>
				<button
					className="oled-btn-primary px-3 py-1 text-xs disabled:cursor-not-allowed disabled:opacity-50"
					disabled={connection.status !== "connected" || !txInput.trim()}
					type="submit"
				>
					<Send size={14} />
					Send
				</button>
			</form>
		</div>
	);
}
