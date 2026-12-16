# Project Guidelines

This project is a VS Code / Open VSX extension that provides unified tools for Arduino development directly in the editor.

## Rules

- Document and explain why the code exists.
- Get pre-indexed knowledge about the project using the Codegraph MCP.
- Always use up-to-date info with the Context7 MCP or searching the web.
- Use **pnpm** (`11.25+`) for package management and workspace lockfiles (`pnpm install`, `cd webview && pnpm install`), and **Bun** for bundling (`bun esbuild.ts`), fast mocked unit tests (`bun run test:bun`), and running local scripts.
- Always use TypeScript instead of JavaScript.
  - After writing a `ts` or `tsx` file, run `bun run check-types` to check for type errors.
- Always use Ultracite (Biome's zero-config preset) for code formatting and linting.
  - Most issues are automatically fixable with `bun run fix`.
  - Before writing a `ts` or `tsx` file, check the [Ultracite Code Standards](ULTRACITE.md).
