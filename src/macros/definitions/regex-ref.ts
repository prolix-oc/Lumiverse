import { withDataInput } from "../data-input";
import { registry } from "../MacroRegistry";
import { evaluate } from "../MacroEvaluator";
import { protectLiteralData, withJsonBlocksProtected } from "../json-blocks";
import { substituteRegexCaptures } from "../../utils/regex-sandbox-core";
import {
  getRegexScriptByScriptId,
} from "../../services/regex-scripts.service";
import {
  regexCaptureReplacementsSandboxed,
  regexCollectSandboxed,
  regexReplaceSandboxed,
  RegexTimeoutError,
} from "../../utils/regex-sandbox";
import { applyRegexTrimStrings } from "../../utils/regex-trim";

const REGEX_REF_TIMEOUT_MS = 500;

/** Normalize a script_id: lowercase, spaces/hyphens → underscores, strip punctuation. */
function normalizeScriptId(raw: string): string {
  return raw.toLowerCase().replace(/[\s\-]+/g, "_").replace(/[^a-z0-9_]/g, "");
}

export function registerRegexRefMacros(): void {
  registry.registerMacro({
    builtIn: true,
    name: "regexInstalled",
    category: "Regex",
    description:
      "Check if a regex script is installed, or apply it to text. " +
      "Without text arg: returns 'true'/'false'. With text arg: applies the regex and returns the result.",
    returnType: "string",
    args: [
      { name: "scriptId", description: "The script_id of the regex script" },
      { name: "text", optional: true, description: "Text to apply the regex to (or use scoped body)" },
    ],
    aliases: ["regex_installed", "hasRegex", "has_regex"],
    handler: withDataInput(async (ctx, hasData) => {
      const scriptId = normalizeScriptId((ctx.args[0] ?? "").trim());
      if (!scriptId) return "";

      const userId = ctx.env.extra.userId as string | undefined;
      if (!userId || ctx.env.extra.spindleRegexAccess === false) {
        ctx.warn("regexInstalled: userId not available in macro environment");
        return ctx.isScoped ? ctx.body : (ctx.args[1] ?? "");
      }

      const script = getRegexScriptByScriptId(userId, scriptId, {
        characterId: typeof ctx.env.extra.characterId === "string" ? ctx.env.extra.characterId : null,
        chatId: typeof ctx.env.chat?.id === "string" ? ctx.env.chat.id : null,
        presetId: typeof ctx.env.extra.presetId === "string" ? ctx.env.extra.presetId : null,
      });

      // No text argument — check mode: return "true"/"false"
      const text = ctx.isScoped ? ctx.body : (ctx.args[1] ?? "");
      if (ctx.args.length < 2 && !ctx.isScoped) {
        return script && !script.disabled ? "true" : "false";
      }

      // Text provided — apply the regex if the script exists and is enabled
      if (!script || script.disabled) return text;

      try {
        let result: string;
        let findRegex = script.find_regex;

        if (script.substitute_macros !== "none") {
          findRegex = (await evaluate(findRegex, ctx.env, registry)).text;
        }

        if (script.substitute_macros === "raw" || (hasData && script.substitute_macros === "after")) {
          // "raw" mode: substitute capture groups BEFORE macro resolution
          // so $1, $2, etc. are available inside macro arguments. Match
          // Matching stays in the sandbox. Literal-data inputs bring captures
          // back so only captured text is shielded; authored macros still run.
          const matches = hasData
            ? (await regexCollectSandboxed(findRegex, script.flags, text, REGEX_REF_TIMEOUT_MS)).map((match) => ({
                index: match.index,
                matchLength: match.fullMatch.length,
                replacement: substituteRegexCaptures(
                  script.replace_string, match.fullMatch, match.groups, match.index, text, match.namedGroups,
                  {
                    transformCapture: (capture) => protectLiteralData(capture, ctx.env),
                    nativeReplacement: script.substitute_macros === "after",
                  },
                ),
              }))
            : await regexCaptureReplacementsSandboxed(
                findRegex,
                script.flags,
                text,
                script.replace_string,
                REGEX_REF_TIMEOUT_MS,
              );

          if (matches.length > 0) {
            const replacements = await Promise.all(
              matches.map(async ({ replacement }) => {
                return withJsonBlocksProtected(replacement, ctx.env, async (protectedText) =>
                  (await evaluate(protectedText, ctx.env, registry, { deferLiteralBraceRestore: true })).text,
                );
              }),
            );
            let out = "";
            let lastIdx = 0;
            for (let i = 0; i < matches.length; i++) {
              const unmatched = text.slice(lastIdx, matches[i].index);
              out += hasData ? protectLiteralData(unmatched, ctx.env) : unmatched;
              out += replacements[i];
              lastIdx = matches[i].index + matches[i].matchLength;
            }
            out += hasData ? protectLiteralData(text.slice(lastIdx), ctx.env) : text.slice(lastIdx);
            result = out;
          } else {
            result = text;
          }
        } else if (script.substitute_macros === "after") {
          const substituted = await regexReplaceSandboxed(
            findRegex,
            script.flags,
            text,
            script.replace_string,
            REGEX_REF_TIMEOUT_MS,
          );
          result = substituted !== text
            ? await withJsonBlocksProtected(substituted, ctx.env, async (protectedText) =>
                (await evaluate(protectedText, ctx.env, registry)).text,
              )
            : substituted;
        } else {
          // "none", "find", or "escaped" mode
          let replaceString = script.replace_string;
          if (
            script.substitute_macros !== "none"
            && script.substitute_macros !== "find"
          ) {
            const resolved = (await evaluate(replaceString, ctx.env, registry)).text;
            replaceString = script.substitute_macros === "escaped"
              ? resolved.replace(/\$/g, "$$$$")
              : resolved;
          }
          result = await regexReplaceSandboxed(
            findRegex,
            script.flags,
            text,
            replaceString,
            REGEX_REF_TIMEOUT_MS,
          );
        }

        return applyRegexTrimStrings(result, script.trim_strings);
      } catch (err) {
        if (err instanceof RegexTimeoutError) {
          ctx.warn(`regexInstalled: script "${scriptId}" exceeded ${REGEX_REF_TIMEOUT_MS}ms`);
        } else {
          ctx.warn(`regexInstalled: failed to apply script "${scriptId}"`);
        }
        return text;
      }
    }),
  });
}
