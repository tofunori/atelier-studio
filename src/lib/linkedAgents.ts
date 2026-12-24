import { AGENT_IDS } from "./providers";
import type { ProviderId } from "./settings";

const MENTION = new RegExp(`(^|\\s)@(${AGENT_IDS.join("|")})(?=\\s|$|[.,!?;:])`, "i");

export type LinkedAgentMention = {
  provider: ProviderId;
  label: string;
  task: string;
};

export function parseLinkedAgentMention(prompt: string): LinkedAgentMention | null {
  const match = MENTION.exec(prompt);
  if (!match) return null;
  return {
    provider: match[2].toLowerCase(),
    label: match[2],
    task: `${prompt.slice(0, match.index)}${match[1]}${prompt
      .slice(match.index + match[0].length)
      .replace(/^[.,!?;:]\s*/, "")}`.trim(),
  };
}
