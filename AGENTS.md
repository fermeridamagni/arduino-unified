# Project Guidelines

This project is a VS Code / Open VSX extension that provides unified tools for Arduino development directly in the editor.

## Rules

- Document and explain why the code exists.
- Get pre-indexed knowledge about the project using the Codegraph MCP.
- Always use up-to-date info with the Context7 MCP or searching the web.
- Use **Bun** as the sole package manager, workspace manager (`bun install`, single root `bun.lock` covering root + `webview`), native bundler (`bun build.ts` via `Bun.build`), script runner (`bun run ...`), and fast unit test runner (`bun run test:bun` / `bun test`). Node.js 24+ is retained only as the runtime for the VS Code Extension Host integration tests (`bun run test`), `dist/mcp-bridge.js`, and VSIX packaging CLIs.
- Always use TypeScript instead of JavaScript.
  - After writing a `ts` or `tsx` file, run `bun run check-types` to check for type errors.
- Always use Ultracite (Biome's zero-config preset) for code formatting and linting.
  - Check with `bun run check`; most issues are automatically fixable with `bun run fix`.
  - Before writing a `ts` or `tsx` file, check the [Ultracite Code Standards](ULTRACITE.md).
