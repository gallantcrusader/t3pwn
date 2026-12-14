/**
 * `Tool` or `Tool(input)`: `|`-separated case-insensitive tool globs; the input part is a glob
 * found anywhere in the call's subject (whitespace collapsed), or `re:<regex>`. MCP tools match
 * by bare name. Subjects: command, file_path, notebook_path, path, url, else the input's JSON.
 */

/** Subjects past this are cut before matching so an operator regex stays cheap. */
const MAX_SUBJECT_CHARS = 16_384;

export interface CompiledToolPattern {
  readonly matches: (toolName: string, subject: string) => boolean;
}

const escapeRegex = (text: string) => text.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
const globSource = (glob: string) => glob.split("*").map(escapeRegex).join("[\\s\\S]*");
const normalizeSpace = (text: string) => text.replace(/\s+/g, " ").trim();

/** The compiled pattern, or why it is not valid. */
export function compileToolPattern(
  pattern: string,
): CompiledToolPattern | { readonly error: string } {
  const trimmed = pattern.trim();
  const open = trimmed.indexOf("(");
  const toolPart = (open === -1 ? trimmed : trimmed.slice(0, open)).trim();
  if (toolPart === "") return { error: "it needs a tool name, or * for every tool" };
  if (open !== -1 && !trimmed.endsWith(")")) return { error: "the input part must end with )" };
  const tools = new RegExp(
    `^(?:${toolPart
      .split("|")
      .map((glob) => globSource(glob.trim()))
      .join("|")})$`,
    "i",
  );
  if (open === -1) return { matches: (toolName) => tools.test(toolName) };

  const inputPart = trimmed.slice(open + 1, -1);
  let input: RegExp;
  let normalize: (subject: string) => string;
  if (inputPart.startsWith("re:")) {
    try {
      input = new RegExp(inputPart.slice(3));
    } catch (cause) {
      return { error: `the regex does not compile: ${String(cause)}` };
    }
    normalize = (subject) => subject;
  } else {
    const glob = normalizeSpace(inputPart);
    if (glob === "") return { error: "the input part is empty" };
    input = new RegExp(globSource(glob));
    normalize = normalizeSpace;
  }
  return {
    matches: (toolName, subject) =>
      tools.test(toolName) && input.test(normalize(subject.slice(0, MAX_SUBJECT_CHARS))),
  };
}

const SUBJECT_KEYS = ["command", "file_path", "notebook_path", "path", "url"] as const;

/** The text a pattern's input part is matched against. */
export function toolPolicySubject(toolInput: unknown): string {
  if (typeof toolInput === "string") return toolInput;
  if (typeof toolInput === "object" && toolInput !== null && !Array.isArray(toolInput)) {
    const record = toolInput as Record<string, unknown>;
    for (const key of SUBJECT_KEYS) {
      const value = record[key];
      if (typeof value === "string") return value;
    }
  }
  try {
    return JSON.stringify(toolInput) ?? "";
  } catch {
    return "";
  }
}
