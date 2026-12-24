import type { EntityKind } from "../../domain/ids.ts";
import type { EntityDto } from "../../services/manuscript-service.ts";

export const guides: Record<EntityKind, Record<string, string>> = {
  character: {
    "Story role": "Whose story is this? What role does this person play in it?",
    "Age & background": "Where did they grow up? What shaped them?",
    Appearance: "Which detail would a stranger remember?",
    Personality: "What do they do under pressure?",
    Voice: "How would they say sorry without using the word?",
    Motivation: "What do they want badly enough to take a risk?",
    Fear: "What would they do anything to avoid?",
    Secret: "What do they keep hidden, and from whom?",
    Backstory: "Which past decision still costs them something?",
    "Arc · Beginning": "What mistaken belief guides them at the start?",
    "Arc · Turning point": "Which event makes that belief impossible to keep?",
    "Arc · Ending": "What choice shows how they have changed?",
  },
  location: {
    "Type of place": "A city, a room, a wilderness, a sacred site?",
    Atmosphere: "What does a visitor hear, smell and notice first?",
    Geography: "What surrounds it? How does someone get there?",
    "Culture & customs": "What would a visitor do that locals find strange?",
    "History & lore": "What story do the locals tell about this place?",
    "Rules & dangers": "What happens here after dark?",
    "Story purpose": "What can happen here that cannot happen elsewhere?",
  },
  faction: {
    "Group type": "Is this a family, organization, community or culture?",
    Purpose: "What holds these people together?",
    Leadership: "Who makes the decisions and who challenges them?",
    "Culture & traditions": "Which rituals, values or taboos define belonging?",
    "History & lore": "What origin story do members share?",
    Conflict: "What could divide them?",
  },
  item: {
    Appearance: "What makes it recognizable?",
    Origin: "Who made it and why?",
    "Rules & limits": "How is it used? What does using it cost?",
    "History & lore": "What stories surround this object?",
    Significance: "Who needs it most?",
  },
  plotline: {
    Premise: "What question drives this thread?",
    Stakes: "Who stands to lose the most?",
    Setup: "Where does the reader first see a clue?",
    Escalation: "What makes it harder to resolve?",
    Payoff: "How does the answer change the story?",
  },
};

export function profileValue(entry: EntityDto, key: string) {
  return entry.attributes.find(a => a.attrKey.toLowerCase() === key.toLowerCase());
}

export function Portrait({ entry }: { entry: EntityDto }) {
  const tone = Array.from(entry.authorLabel).reduce((n, c) => n + c.charCodeAt(0), 0) % 5;
  return (
    <svg className="story-portrait" aria-hidden="true" data-tone={tone} viewBox="0 0 80 80" fill="currentColor">
      <circle cx="40" cy="40" r="40" opacity=".15" />
      {entry.kind === "character" ? <>
        <circle cx="42" cy="29" r="18" fill="var(--surface-paper)" />
        <path d="M11 66Q15 57 30 54Q36 51 33 44Q23 39 25 25Q28 10 43 12Q58 13 58 28L62 36L57 37L55 45L46 46L47 53Q63 56 69 66A39 39 0 0 1 11 66Z" />
        <path d={tone % 2 ? "M25 28Q17 44 15 52Q27 59 35 46L32 28Z" : "M25 29Q17 17 33 15L45 18Z"}/>
      </> : <g fill="none" stroke="currentColor" strokeWidth="3" strokeLinejoin="round">
        {entry.kind === "location" && <path d="M10 58 31 20 44 43 53 30 70 58ZM24 33l7 4 6-5"/>}
        {entry.kind === "item" && <path d="M14 31 26 18H54L66 31 40 62ZM14 31H66M40 62 30 31 40 18 50 31Z"/>}
        {entry.kind === "faction" && <path d="M20 22 40 15 60 22V40Q60 54 40 65Q20 54 20 40ZM40 24V54M29 35H51"/>}
        {entry.kind === "plotline" && <path d="M15 57Q60 56 40 38T65 20M53 14 65 20 59 32"/>}
      </g>}
    </svg>
  );
}
