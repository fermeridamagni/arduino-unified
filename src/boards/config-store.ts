import * as vscode from "vscode";

/**
 * Persisted board configuration (programmer, config options per FQBN).
 */
export interface BoardConfig {
  /** Board-specific config options (e.g., cpu speed, flash size) */
  configOptions: Record<string, string>;
  /** Last used port address */
  lastPort?: string;
  /** Selected programmer for this board */
  programmer?: string;
}

/**
 * Splits a full FQBN (e.g. `arduino:avr:nano:cpu=atmega328old`) into its
 * base 3-part FQBN (`arduino:avr:nano`) and parsed key=value options.
 */
export function parseFqbnOptions(fqbn: string): {
  baseFqbn: string;
  options: Record<string, string>;
} {
  const trimmed = fqbn.trim();
  const parts = trimmed.split(":");
  if (parts.length <= 3) {
    return { baseFqbn: trimmed, options: {} };
  }

  const baseFqbn = parts.slice(0, 3).join(":");
  const optionPart = parts.slice(3).join(":");
  const options: Record<string, string> = {};

  for (const pair of optionPart.split(",")) {
    const eqIndex = pair.indexOf("=");
    if (eqIndex > 0) {
      const key = pair.slice(0, eqIndex).trim();
      const value = pair.slice(eqIndex + 1).trim();
      if (key && value) {
        options[key] = value;
      }
    }
  }

  return { baseFqbn, options };
}

/**
 * Returns the normalized 3-segment base FQBN without any trailing `:k=v` options.
 */
export function stripFqbnOptions(fqbn: string): string {
  return parseFqbnOptions(fqbn).baseFqbn;
}

/**
 * Storage key for the board config store.
 */
const STORAGE_KEY = "arduinoUnified.boardConfigs";

/**
 * BoardConfigStore persists per-board configuration in VSCode globalState.
 * This includes selected programmer, board-specific config options
 * (like CPU speed, flash size), and last used port.
 */
export class BoardConfigStore implements vscode.Disposable {
  private readonly globalState: vscode.Memento;
  private configs: Map<string, BoardConfig>;
  private readonly _onDidChangeConfig = new vscode.EventEmitter<string>();

  /** Fired with the normalized base FQBN whenever board options or programmer change. */
  readonly onDidChangeConfig: vscode.Event<string> =
    this._onDidChangeConfig.event;

  constructor(globalState: vscode.Memento) {
    this.globalState = globalState;
    this.configs = new Map(
      Object.entries(
        globalState.get<Record<string, BoardConfig>>(STORAGE_KEY, {})
      )
    );
  }

  /**
   * Gets the configuration for a board by FQBN (normalized to base FQBN).
   */
  getConfig(fqbn: string): BoardConfig {
    const baseFqbn = stripFqbnOptions(fqbn);
    const existing = this.configs.get(baseFqbn) ?? this.configs.get(fqbn);
    if (!existing) {
      return { configOptions: {} };
    }
    return {
      ...existing,
      configOptions: { ...existing.configOptions },
    };
  }

  /**
   * Sets the programmer for a board.
   */
  async setProgrammer(fqbn: string, programmer: string): Promise<void> {
    const baseFqbn = stripFqbnOptions(fqbn);
    const config = this.getConfig(baseFqbn);
    config.programmer = programmer;
    await this.save(baseFqbn, config);
  }

  /**
   * Gets the selected programmer for a board.
   */
  getProgrammer(fqbn: string): string | undefined {
    return this.getConfig(fqbn).programmer;
  }

  /**
   * Sets a board config option (e.g., `cpu=atmega328p`).
   */
  async setConfigOption(
    fqbn: string,
    optionId: string,
    value: string
  ): Promise<void> {
    const baseFqbn = stripFqbnOptions(fqbn);
    const config = this.getConfig(baseFqbn);
    config.configOptions[optionId] = value;
    await this.save(baseFqbn, config);
  }

  /**
   * Replaces all config options for a board at once.
   */
  async setConfigOptions(
    fqbn: string,
    options: Record<string, string>
  ): Promise<void> {
    const baseFqbn = stripFqbnOptions(fqbn);
    const config = this.getConfig(baseFqbn);
    config.configOptions = { ...options };
    await this.save(baseFqbn, config);
  }

  /**
   * Resets all stored config options for a board back to platform defaults.
   */
  async resetConfigOptions(fqbn: string): Promise<void> {
    const baseFqbn = stripFqbnOptions(fqbn);
    const config = this.getConfig(baseFqbn);
    config.configOptions = {};
    await this.save(baseFqbn, config);
  }

  /**
   * Gets all config options for a board.
   */
  getConfigOptions(fqbn: string): Record<string, string> {
    return { ...this.getConfig(fqbn).configOptions };
  }

  /**
   * Returns the FQBN with config options appended.
   * Merges any inline options present on `fqbn` with stored overrides cleanly
   * so calling this with an already-qualified FQBN never duplicates colons.
   * e.g., `arduino:avr:mega:cpu=atmega2560`
   */
  getFqbnWithOptions(fqbn: string): string {
    const { baseFqbn, options: inlineOptions } = parseFqbnOptions(fqbn);
    if (!baseFqbn) {
      return "";
    }
    const mergedOptions = {
      ...inlineOptions,
      ...this.getConfigOptions(baseFqbn),
    };
    const entries = Object.entries(mergedOptions);
    if (entries.length === 0) {
      return baseFqbn;
    }
    const optionString = entries
      .map(([key, value]) => `${key}=${value}`)
      .join(",");
    return `${baseFqbn}:${optionString}`;
  }

  /**
   * Sets the last used port for a board.
   */
  async setLastPort(fqbn: string, portAddress: string): Promise<void> {
    const baseFqbn = stripFqbnOptions(fqbn);
    const config = this.getConfig(baseFqbn);
    config.lastPort = portAddress;
    await this.save(baseFqbn, config);
  }

  /**
   * Gets the last used port for a board.
   */
  getLastPort(fqbn: string): string | undefined {
    return this.getConfig(fqbn).lastPort;
  }

  /**
   * Clears configuration for a specific board.
   */
  async clearConfig(fqbn: string): Promise<void> {
    const baseFqbn = stripFqbnOptions(fqbn);
    this.configs.delete(baseFqbn);
    this.configs.delete(fqbn);
    await this.persist();
    this._onDidChangeConfig.fire(baseFqbn);
  }

  /**
   * Clears all stored board configurations.
   */
  async clearAll(): Promise<void> {
    this.configs.clear();
    await this.persist();
    this._onDidChangeConfig.fire("");
  }

  /**
   * Returns all stored FQBNs.
   */
  getStoredFqbns(): string[] {
    return [...this.configs.keys()];
  }

  dispose(): void {
    this._onDidChangeConfig.dispose();
  }

  /**
   * Saves a board config and persists to globalState.
   */
  private async save(fqbn: string, config: BoardConfig): Promise<void> {
    this.configs.set(fqbn, config);
    await this.persist();
    this._onDidChangeConfig.fire(fqbn);
  }

  /**
   * Persists the entire config map to globalState.
   */
  private async persist(): Promise<void> {
    const obj = Object.fromEntries(this.configs);
    await this.globalState.update(STORAGE_KEY, obj);
  }
}
