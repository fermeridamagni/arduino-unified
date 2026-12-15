/**
 * Pure line-buffering and Arduino Serial Plotter line parser.
 * Shared between the extension host and the React webview bundle.
 */

export interface PlotterSampleEntry {
  label?: string;
  value: number;
}

const LABELED_TOKEN_PATTERN =
  /^([^:=\s]+)\s*[:=]\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)$/;
const NUMERIC_TOKEN_PATTERN = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;

/**
 * Buffers arbitrary USB serial chunks and yields only complete newline-terminated
 * lines so split packets never corrupt numeric samples or crash lines.
 */
export class SerialLineBuffer {
  private remainder = "";

  push(chunk: string): string[] {
    const combined = this.remainder + chunk;
    const parts = combined.split(/\r?\n/);
    this.remainder = parts.pop() ?? "";
    return parts;
  }

  flush(): string | null {
    if (!this.remainder) {
      return null;
    }
    const line = this.remainder;
    this.remainder = "";
    return line;
  }

  clear(): void {
    this.remainder = "";
  }
}

/**
 * Parses a single Arduino Serial Plotter line supporting:
 * - Standard labeled format: `temp:23.4, humidity:55.1` or `x=1.2 y=3.4`
 * - Plain numeric format: `12.3, 45.6, 78.9` or `12.3\t45.6` or `12.3 45.6`
 *
 * Non-numeric prose lines return an empty array without producing bogus spikes.
 */
export function parsePlotterLine(line: string): PlotterSampleEntry[] {
  const trimmed = line.trim();
  if (!trimmed) {
    return [];
  }

  // Split by comma, tab, or whitespace while keeping `label: value` intact
  const normalized = trimmed.replace(/\s*([:=])\s*/g, "$1");
  const tokens = normalized.split(/[,\t\s]+/).filter(Boolean);
  if (tokens.length === 0) {
    return [];
  }

  const samples: PlotterSampleEntry[] = [];
  for (const token of tokens) {
    const labeled = LABELED_TOKEN_PATTERN.exec(token);
    if (labeled) {
      const value = Number.parseFloat(labeled[2]);
      if (!Number.isNaN(value) && Number.isFinite(value)) {
        samples.push({ label: labeled[1], value });
      }
      continue;
    }

    if (NUMERIC_TOKEN_PATTERN.test(token)) {
      const value = Number.parseFloat(token);
      if (!Number.isNaN(value) && Number.isFinite(value)) {
        samples.push({ value });
      }
    }
  }

  return samples;
}
