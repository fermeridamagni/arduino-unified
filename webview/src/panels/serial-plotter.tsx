import { Activity, Download, Pause, Play, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AlignedData } from "uplot";
import uPlot from "uplot";
import UplotReact from "uplot-react";
import "uplot/dist/uPlot.min.css";
import type {
	PlotterConnectionStatus,
	SerialPlotterHostMessage,
} from "../../../src/webview/protocol";
import { vscode } from "../vscode";

const MAX_DATA_POINTS = 500;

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
	const [connection, setConnection] = useState<ConnectionInfo>({
		status: "disconnected",
	});
	const [plotSize, setPlotSize] = useState({ height: 320, width: 640 });

	// Data for uPlot: [ [x1, x2...], [y11, y12...], [y21, y22...], ... ]
	const [data, setData] = useState<number[][]>([[]]);

	const containerRef = useRef<HTMLDivElement | null>(null);
	const dataRef = useRef<number[][]>([[]]);
	const isPausedRef = useRef(false);
	const animationFrameRef = useRef<number | null>(null);

	useEffect(() => {
		isPausedRef.current = isPaused;
	}, [isPaused]);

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

	const processIncomingData = useCallback(
		(line: string) => {
			const nums = line
				.split(/[,\s]+/)
				.map(Number.parseFloat)
				.filter((n) => !Number.isNaN(n));
			if (nums.length === 0) {
				return;
			}

			const currentData = [...dataRef.current];
			const now = Date.now() / 1000;

			if (nums.length + 1 > currentData.length) {
				const needed = nums.length + 1 - currentData.length;
				for (let i = 0; i < needed; i++) {
					currentData.push([]);
					setSeriesNames((prev) => [...prev, `Value ${prev.length}`]);
				}
			}

			currentData[0].push(now);

			for (let i = 0; i < nums.length; i++) {
				currentData[i + 1].push(nums[i]);
			}

			if (currentData[0].length > MAX_DATA_POINTS) {
				for (const series of currentData) {
					series.shift();
				}
			}

			dataRef.current = currentData;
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
				processIncomingData(message.data);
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
		// Request initial connection status snapshot from extension host
		vscode.postMessage({ type: "SERIAL_PLOTTER_READY" });
		return () => window.removeEventListener("message", handleMessage);
	}, [processIncomingData]);

	const handleClear = () => {
		if (animationFrameRef.current !== null) {
			cancelAnimationFrame(animationFrameRef.current);
			animationFrameRef.current = null;
		}
		const emptyData: number[][] = new Array(seriesNames.length)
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
				if (v === undefined) {
					return "";
				}
				return idx === 0 ? new Date(v * 1000).toISOString() : String(v);
			});
			rows.push(values.join(","));
		}
		vscode.postMessage({ csv: rows.join("\n"), type: "SERIAL_EXPORT_CSV" });
	};

	const options: uPlot.Options = {
		width: plotSize.width,
		height: plotSize.height,
		title: "",
		tzDate: (ts) => uPlot.tzDate(new Date(ts * 1e3), "UTC"),
		series: seriesNames.map((name, i) => {
			const colors = ["#00979C", "#FF5722", "#4CAF50", "#E040FB", "#FFEB3B"];
			if (i === 0) {
				return {
					label: "Time",
					value: (_u, v) =>
						v == null ? "--" : new Date(v * 1000).toLocaleTimeString(),
				};
			}

			return {
				label: name,
				stroke: colors[(i - 1) % colors.length],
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
		},
	};

	return (
		<div className="flex h-full flex-col bg-black">
			{/* Header & Controls */}
			<div className="mb-4 flex flex-wrap items-center justify-between gap-2">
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

				<div className="flex items-center gap-2">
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
							Print numbers separated by commas or spaces.
						</p>
					</div>
				)}
			</div>
		</div>
	);
}
