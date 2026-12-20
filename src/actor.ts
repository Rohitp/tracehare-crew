/** Subagent types that are a job rather than a name ("Explore"), or a plugin's internal name ("codex:codex-rescue"). */
const TYPE_ROLE: Record<string, string> = { explore: "search", plan: "planning", "codex-rescue": "codex", "claude-code-guide": "docs", "statusline-setup": "setup" };
const GENERIC_TYPES = new Set(["general-purpose", "subagent", "fork", "agent", "workflow-subagent", "claude"]);
/** The role a subagent type gives, without a plugin prefix; null when the type says nothing (general-purpose). */
export function typeRole(type?: string | null): string | null {
  const name = (type ?? "").replace(/^[\w-]+:/, "").trim().toLowerCase();
  if (!name || GENERIC_TYPES.has(name)) return null;
  return TYPE_ROLE[name] ?? name;
}
// Also embedded in the page. Keep this function self-contained and return plain text.
export function agentName(role?: string | null, tool?: string | null): string {
  const raw = (role || "").trim().replace(/^agent:/i, "");
  // Runs saved before roles were cleaned up can still hold a subagent's type ("codex:codex-rescue", "general-purpose").
  // Kept inside this function because the web page gets its source text (see typeRole for the same rules).
  const bare = /^[\w-]+:[\w-]+$/.test(raw) ? raw.replace(/^[\w-]+:/, "").toLowerCase() : raw;
  const types: Record<string, string> = { explore: "search", plan: "planning", "codex-rescue": "codex", "claude-code-guide": "docs", "statusline-setup": "setup", "general-purpose": "", "workflow-subagent": "" };
  const name = types[bare.toLowerCase()] ?? bare;
  if (name.includes(", ")) return new Intl.ListFormat("en-GB").format(name.split(", ").map(r => agentName(r)));
  if (/^(a|an|the) (.* )?(sub)?agent$/i.test(name)) return name;
  if (/ agent$/i.test(name)) return "the " + name;
  const app = (value: string) => {
    switch (value.toLowerCase()) {
      case "claude": case "claude-code": case "claude code": return "a Claude Code agent";
      case "claude-desktop": case "claude desktop": return "a Claude Desktop agent";
      case "codex": return "a Codex agent";
      case "cursor": return "a Cursor agent";
      case "antigravity": return "an Antigravity agent";
      default: return "";
    }
  };
  const knownApp = app(name);
  if (knownApp) return knownApp;
  if (!name || /^(main|agent|subagent|session|side session|another session|unknown)$/i.test(name))
    return app(tool || "") || "an agent";
  switch (name.toLowerCase()) {
    case "engineer": case "engineering": return "the engineering agent";
    case "tester": case "testing": return "the testing agent";
    case "reviewer": case "review": return "the review agent";
    case "coordinator": return "the coordinator agent";
    // A role is one to three lower-case words; anything else is a session's title, so name the app and keep the title.
    default: {
      if (!/[A-Z]/.test(name) && name.split(" ").length <= 3) return "the " + name + " agent";
      // A session title: drop the old product name some titles start with, and keep it short.
      const title = name.replace(/^(muninn|tracehare[- ]crew)( on|:)\s*/i, "").replace(/\s*\((from|see) [^)]*\)$/i, "");
      const cut = title.length > 40 ? title.slice(0, 40).replace(/\s+\S*$/, "") + "…" : title;
      return (app(tool || "") || "an agent") + " (" + cut + ")";
    }
  }
}
