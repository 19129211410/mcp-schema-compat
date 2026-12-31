import { spawn } from "node:child_process";

const DEFAULT_PROTOCOL_VERSION = "2024-11-05";
const DEFAULT_TIMEOUT_MS = 15000;
const MAX_PAGINATION_PAGES = 100;
const MAX_STDERR_BYTES = 8192;

/**
 * Parse a command string (or string[]) into `{ cmd, args }`.
 * Handles single and double quotes while preserving Windows path backslashes.
 *
 * @param {string | string[]} command
 * @returns {{ cmd: string, args: string[] }}
 */
export function parseCommand(command) {
  if (Array.isArray(command)) {
    if (command.length === 0 || typeof command[0] !== "string" || command[0].trim() === "") {
      throw new TypeError("Command array must start with a non-empty executable string.");
    }
    return { cmd: command[0], args: command.slice(1).map(String) };
  }

  if (typeof command !== "string" || command.trim() === "") {
    throw new TypeError("Command must be a non-empty string or string array.");
  }

  const tokens = [];
  let current = "";
  let quote = null;
  let tokenStarted = false;

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];

    if (quote === '"') {
      if (ch === "\\" && i + 1 < command.length && (command[i + 1] === '"' || command[i + 1] === "\\")) {
        current += command[i + 1];
        i += 1;
      } else if (ch === '"') {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      tokenStarted = true;
      continue;
    }

    if (/\s/.test(ch)) {
      if (tokenStarted) {
        tokens.push(current);
        current = "";
        tokenStarted = false;
      }
      continue;
    }

    current += ch;
    tokenStarted = true;
  }

  if (quote !== null) {
    throw new SyntaxError(`Unterminated ${quote} quote in command: ${command}`);
  }

  if (tokenStarted) {
    tokens.push(current);
  }

  if (tokens.length === 0) {
    throw new TypeError("Command parsed to zero tokens.");
  }

  return { cmd: tokens[0], args: tokens.slice(1) };
}

/**
 * Terminate a child process cleanly across Windows and POSIX without leaving hanging handles.
 *
 * @param {import("node:child_process").ChildProcess} child
 * @returns {Promise<void>}
 */
async function cleanupChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    child?.stdout?.destroy();
    child?.stderr?.destroy();
    return;
  }

  const waitExit = (ms) =>
    new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve(true);
        return;
      }
      let settled = false;
      const done = (exited) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.off("exit", onExit);
        child.off("close", onExit);
        resolve(exited);
      };
      const onExit = () => done(true);
      const timer = setTimeout(() => done(false), ms);
      timer.unref?.();
      child.once("exit", onExit);
      child.once("close", onExit);
    });

  // 1. Politely close stdin so stdio MCP servers observing EOF exit cleanly.
  try {
    child.stdin?.end();
  } catch {
    // Ignore already-closed stdin.
  }

  if (await waitExit(150)) {
    child.stdout?.destroy();
    child.stderr?.destroy();
    return;
  }

  // 2. Send SIGTERM (or default TerminateProcess on Windows).
  try {
    child.kill("SIGTERM");
  } catch {
    // Ignore if already exited.
  }

  if (await waitExit(250)) {
    child.stdout?.destroy();
    child.stderr?.destroy();
    return;
  }

  // 3. Force kill as last resort.
  try {
    child.kill(process.platform === "win32" ? undefined : "SIGKILL");
  } catch {
    // Ignore if already exited.
  }

  await waitExit(200);
  child.stdout?.destroy();
  child.stderr?.destroy();
  child.unref?.();
}

/**
 * Spawn a local stdio MCP server, execute the JSON-RPC 2.0 handshake:
 *   `initialize` -> `notifications/initialized` -> `tools/list` (paginated)
 * over newline-delimited JSON, return extracted tools, and cleanly tear down the child process.
 *
 * @param {string | string[]} command
 * @param {{
 *   timeoutMs?: number,
 *   cwd?: string,
 *   env?: Record<string, string | undefined>,
 *   protocolVersion?: string,
 *   clientInfo?: { name: string, version: string },
 *   shell?: boolean
 * }} [opts]
 * @returns {Promise<{
 *   tools: Array<Record<string, unknown>>,
 *   serverInfo: Record<string, unknown> | null,
 *   protocolVersion: string | null,
 *   capabilities: Record<string, unknown> | null
 * }>}
 */
export async function probeStdioMcp(command, opts = {}) {
  const {
    timeoutMs = DEFAULT_TIMEOUT_MS,
    cwd,
    env,
    protocolVersion = DEFAULT_PROTOCOL_VERSION,
    clientInfo = { name: "mcp-schema-compat", version: "0.1.0" },
    shell = false
  } = opts;

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError(`timeoutMs must be a positive number (received ${timeoutMs}).`);
  }

  const { cmd, args } = parseCommand(command);

  const child = spawn(cmd, args, {
    stdio: ["pipe", "pipe", "pipe"],
    cwd,
    env: env ? { ...process.env, ...env } : process.env,
    windowsHide: true,
    shell
  });

  let stderrBuf = "";
  let stdoutBuf = "";
  let nextId = 1;
  let closed = false;
  let closeReason = null;

  /** @type {Map<number, { resolve: (msg: any) => void, reject: (err: Error) => void }>} */
  const pending = new Map();

  const rejectAllPending = (err) => {
    for (const entry of pending.values()) {
      entry.reject(err);
    }
    pending.clear();
  };

  const formatStderrHint = () => {
    const trimmed = stderrBuf.trim();
    return trimmed ? `\nServer stderr:\n${trimmed}` : "";
  };

  child.stderr.on("data", (chunk) => {
    if (stderrBuf.length < MAX_STDERR_BYTES) {
      stderrBuf += chunk.toString("utf8").slice(0, MAX_STDERR_BYTES - stderrBuf.length);
    }
  });

  child.on("error", (err) => {
    closed = true;
    closeReason = new Error(`Failed to spawn MCP server "${cmd}": ${err.message}`);
    rejectAllPending(closeReason);
  });

  child.on("exit", (code, signal) => {
    closed = true;
    closeReason = new Error(
      `MCP server exited prematurely (code=${code}, signal=${signal}).${formatStderrHint()}`
    );
    rejectAllPending(closeReason);
  });

  // Prevent unhandled EPIPE if server exits while writing
  child.stdin.on("error", () => {});

  const sendMessage = (payload) => {
    if (closed || !child.stdin.writable) {
      throw closeReason ?? new Error("MCP server stdin is closed.");
    }
    child.stdin.write(`${JSON.stringify(payload)}\n`);
  };

  const handleIncomingLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line || !line.startsWith("{")) return;

    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }

    if (typeof msg !== "object" || msg === null) return;

    // Handle JSON-RPC responses matching a pending request id
    if (
      Object.prototype.hasOwnProperty.call(msg, "id") &&
      (Object.prototype.hasOwnProperty.call(msg, "result") ||
        Object.prototype.hasOwnProperty.call(msg, "error"))
    ) {
      const waiter = pending.get(msg.id);
      if (waiter) {
        pending.delete(msg.id);
        if (msg.error) {
          const code = msg.error.code ?? "unknown";
          const message = msg.error.message ?? JSON.stringify(msg.error);
          waiter.reject(new Error(`MCP JSON-RPC error (${code}): ${message}`));
        } else {
          waiter.resolve(msg.result);
        }
      }
      return;
    }

    // Respond politely to server-initiated ping requests so handshake does not stall
    if (
      Object.prototype.hasOwnProperty.call(msg, "id") &&
      typeof msg.method === "string" &&
      msg.method === "ping"
    ) {
      try {
        sendMessage({ jsonrpc: "2.0", id: msg.id, result: {} });
      } catch {
        // Ignore if shutting down.
      }
    }
  };

  child.stdout.on("data", (chunk) => {
    stdoutBuf += chunk.toString("utf8");
    const lines = stdoutBuf.split(/\r?\n/);
    stdoutBuf = lines.pop() ?? "";
    for (const line of lines) {
      handleIncomingLine(line);
    }
  });

  const sendRequest = (method, params) => {
    if (closed) {
      return Promise.reject(closeReason ?? new Error("MCP server is closed."));
    }
    const id = nextId;
    nextId += 1;

    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try {
        sendMessage({ jsonrpc: "2.0", id, method, params });
      } catch (err) {
        pending.delete(id);
        reject(err);
      }
    });
  };

  let timeoutTimer;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutTimer = setTimeout(() => {
      const err = new Error(
        `Timed out after ${timeoutMs}ms waiting for stdio MCP server handshake/tools/list.${formatStderrHint()}`
      );
      rejectAllPending(err);
      reject(err);
    }, timeoutMs);
    timeoutTimer.unref?.();
  });

  const runHandshake = async () => {
    const initResult = await sendRequest("initialize", {
      protocolVersion,
      capabilities: {},
      clientInfo
    });

    sendMessage({
      jsonrpc: "2.0",
      method: "notifications/initialized"
    });

    const allTools = [];
    let cursor;
    let pages = 0;

    do {
      pages += 1;
      if (pages > MAX_PAGINATION_PAGES) {
        throw new Error(`Exceeded maximum tools/list pagination depth (${MAX_PAGINATION_PAGES}).`);
      }
      const listParams = cursor ? { cursor } : {};
      const listResult = await sendRequest("tools/list", listParams);
      if (listResult && Array.isArray(listResult.tools)) {
        allTools.push(...listResult.tools);
      }
      cursor =
        listResult && typeof listResult.nextCursor === "string" && listResult.nextCursor !== ""
          ? listResult.nextCursor
          : undefined;
    } while (cursor);

    return {
      tools: allTools,
      serverInfo:
        initResult && typeof initResult.serverInfo === "object" ? initResult.serverInfo : null,
      protocolVersion:
        initResult && typeof initResult.protocolVersion === "string"
          ? initResult.protocolVersion
          : null,
      capabilities:
        initResult && typeof initResult.capabilities === "object" ? initResult.capabilities : null
    };
  };

  try {
    return await Promise.race([runHandshake(), timeoutPromise]);
  } finally {
    clearTimeout(timeoutTimer);
    await cleanupChild(child);
  }
}
