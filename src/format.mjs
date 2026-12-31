/**
 * Output formatters for lint reports (terminal text, JSON, and GitHub-flavored Markdown).
 */

const TARGET_LABELS = {
  openai: "OpenAI strict",
  gemini: "Gemini parameters",
  "gemini-json-schema": "Gemini JSON Schema",
  anthropic: "Anthropic"
};

/**
 * Pad a string to a minimum column width.
 * @param {string} str
 * @param {number} width
 * @returns {string}
 */
function pad(str, width) {
  return str.length >= width ? str : str + " ".repeat(width - str.length);
}

/**
 * Escape Markdown table cell special characters.
 * @param {string} text
 * @returns {string}
 */
function escapeMd(text) {
  return String(text).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

/**
 * Format a provider cell for text output.
 * @param {{ status: string, errors: number, warnings: number }} cell
 * @returns {string}
 */
function formatTextCell(cell) {
  if (cell.status === "pass") return "PASS";
  if (cell.status === "warn") return `WARN (${cell.warnings}w)`;
  return `FAIL (${cell.errors}e/${cell.warnings}w)`;
}

/**
 * Format a provider cell for Markdown output.
 * @param {{ status: string, errors: number, warnings: number }} cell
 * @returns {string}
 */
function formatMdCell(cell) {
  if (cell.status === "pass") return "✅ Pass";
  if (cell.status === "warn") return `⚠️ Warn (${cell.warnings}w)`;
  return `❌ Fail (${cell.errors}e, ${cell.warnings}w)`;
}

/**
 * Format a lint report as human-readable terminal text.
 * @param {ReturnType<import("./lint.mjs").lintToolSchemas>} report
 * @returns {string}
 */
export function formatLintText(report) {
  const lines = [];
  lines.push(
    `MCP Schema Compatibility Report — ${report.toolCount} tool(s), ${report.summary.totalErrors} error(s), ${report.summary.totalWarnings} warning(s)`
  );
  lines.push("");

  // Provider compatibility matrix table
  const headers = ["Tool", ...report.targets.map((t) => TARGET_LABELS[t] ?? t)];
  const rows = report.providerMatrix.map((row) => [
    row.tool,
    ...report.targets.map((t) => formatTextCell(row.providers[t]))
  ]);

  const colWidths = headers.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => r[i].length))
  );

  lines.push(headers.map((h, i) => pad(h, colWidths[i])).join("  "));
  lines.push(colWidths.map((w) => "-".repeat(w)).join("  "));
  for (const row of rows) {
    lines.push(row.map((cell, i) => pad(cell, colWidths[i])).join("  "));
  }

  // Per-tool diagnostics
  const toolsWithIssues = report.tools.filter(
    (t) => t.errors.length > 0 || t.warnings.length > 0
  );

  if (toolsWithIssues.length > 0) {
    lines.push("");
    lines.push("Diagnostics:");
    for (const tool of toolsWithIssues) {
      lines.push(`  ${tool.name}`);
      for (const diag of [...tool.errors, ...tool.warnings]) {
        const tag = diag.severity === "error" ? "ERROR" : "WARN ";
        lines.push(`    [${tag}] (${diag.target}) ${diag.code} at ${diag.path}: ${diag.message}`);
      }
    }
  } else {
    lines.push("");
    lines.push("All tools passed with zero errors and zero warnings.");
  }

  return lines.join("\n");
}

/**
 * Format a lint report as pretty-printed JSON.
 * @param {ReturnType<import("./lint.mjs").lintToolSchemas>} report
 * @returns {string}
 */
export function formatLintJson(report) {
  return JSON.stringify(report, null, 2);
}

/**
 * Format a lint report as GitHub-flavored Markdown (ideal for `$GITHUB_STEP_SUMMARY`).
 * @param {ReturnType<import("./lint.mjs").lintToolSchemas>} report
 * @returns {string}
 */
export function formatLintMarkdown(report) {
  const lines = [];
  const overallBadge =
    report.summary.status === "pass"
      ? "✅ Pass"
      : report.summary.status === "warn"
        ? "⚠️ Warnings"
        : "❌ Incompatible";

  lines.push("## MCP Schema Compatibility Report");
  lines.push("");
  lines.push(
    `**Status:** ${overallBadge} · **Tools:** ${report.toolCount} · **Errors:** ${report.summary.totalErrors} · **Warnings:** ${report.summary.totalWarnings}`
  );
  lines.push("");

  // Provider matrix
  const headerCols = ["Tool", ...report.targets.map((t) => TARGET_LABELS[t] ?? t)];
  lines.push(`| ${headerCols.join(" | ")} |`);
  lines.push(`| ${headerCols.map(() => "---").join(" | ")} |`);

  for (const row of report.providerMatrix) {
    const cells = [
      `\`${escapeMd(row.tool)}\``,
      ...report.targets.map((t) => formatMdCell(row.providers[t]))
    ];
    lines.push(`| ${cells.join(" | ")} |`);
  }

  // Provider totals
  const summaryCells = [
    "**Compatible**",
    ...report.targets.map((t) => {
      const s = report.summary.byTarget[t];
      return `${s.compatible}/${report.toolCount}`;
    })
  ];
  lines.push(`| ${summaryCells.join(" | ")} |`);

  // Diagnostics table if any issues exist
  const allDiags = [...report.errors, ...report.warnings];
  if (allDiags.length > 0) {
    lines.push("");
    lines.push("### Diagnostics");
    lines.push("");
    lines.push("| Severity | Tool | Target | Code | Path | Message |");
    lines.push("| --- | --- | --- | --- | --- | --- |");
    for (const d of allDiags) {
      const sev = d.severity === "error" ? "❌ Error" : "⚠️ Warn";
      lines.push(
        `| ${sev} | \`${escapeMd(d.tool ?? "")}\` | \`${escapeMd(d.target ?? "")}\` | \`${escapeMd(d.code)}\` | \`${escapeMd(d.path)}\` | ${escapeMd(d.message)} |`
      );
    }
  }

  return lines.join("\n") + "\n";
}
