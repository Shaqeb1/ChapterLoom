export interface StoryTemplate {
  name: string;
  description: string;
  steps: [title: string, prompt: string][];
}

export const templates: StoryTemplate[] = [
  {
    name: "Three acts",
    description: "Build a story around a decision, a struggle and its consequences.",
    steps: [
      ["Ordinary life", "What does your protagonist want before the story disrupts their routine?"],
      ["The invitation", "What happens that makes staying put impossible?"],
      ["A difficult choice", "Which decision closes the door behind them?"],
      ["The reversal", "What discovery changes the meaning of the goal?"],
      ["The lowest point", "What does the protagonist lose by repeating an old mistake?"],
      ["The final test", "How does a different choice decide the conflict?"],
      ["A changed life", "Show one small detail that could never have appeared in the opening."],
    ],
  },
  {
    name: "Hero’s journey",
    description: "Follow someone into unfamiliar territory and back home.",
    steps: [
      ["The call", "What need in the ordinary world asks the hero to leave?"],
      ["Resistance", "What makes them refuse, and who helps them reconsider?"],
      ["The threshold", "What is the first rule of the new world they break?"],
      ["Allies and trials", "Who earns their trust, and what does it cost?"],
      ["The ordeal", "Which fear must they face without help?"],
      ["The prize", "What do they gain that makes returning difficult?"],
      ["The road home", "What final test proves they have changed?"],
      ["The return", "How does someone else benefit from what the hero learned?"],
    ],
  },
  {
    name: "Seven points",
    description: "Design a strong contrast between the opening and ending.",
    steps: [
      ["Hook", "Show the protagonist far from the person they will become."],
      ["First turn", "What event commits them to a new path?"],
      ["First pressure", "How does the opposition demonstrate its power?"],
      ["Midpoint", "When does the protagonist go from reacting to taking initiative?"],
      ["Second pressure", "What indispensable support disappears?"],
      ["Second turn", "What new understanding gives them a way forward?"],
      ["Resolution", "How does the protagonist use that understanding to act?"],
    ],
  },
  {
    name: "Mystery",
    description: "Lay a trail of clues and give the reader a fair chance to solve it.",
    steps: [
      ["The unanswered question", "What disturbing detail draws the investigator in?"],
      ["First clue", "What does the reader notice before knowing why it matters?"],
      ["Competing motives", "Who has a convincing reason to hide the truth?"],
      ["A plausible mistake", "What true detail leads to the wrong conclusion?"],
      ["The contradiction", "What cannot be true if the current theory is right?"],
      ["The reveal", "How does a familiar clue finally make sense?"],
      ["Aftermath", "Who pays the price of the truth coming out?"],
    ],
  },
  {
    name: "Romance",
    description: "Trace a relationship through attraction, vulnerability and choice.",
    steps: [
      ["First encounter", "What makes these two people remember one another?"],
      ["A reason to stay", "What shared problem keeps bringing them together?"],
      ["A private moment", "What does one reveal that the other treats with care?"],
      ["The divide", "Which incompatible needs put their trust at risk?"],
      ["A choice freely made", "What action demonstrates growth without demanding a reward?"],
      ["A future together", "What does their new understanding look like in daily life?"],
    ],
  },
  {
    name: "Fantasy adventure",
    description: "Connect the rules of an imagined world to a personal quest.",
    steps: [
      ["A rule of the world", "Show the cost of magic through a small, everyday choice."],
      ["The breach", "Which broken rule threatens someone the hero loves?"],
      ["An uneasy alliance", "Who knows the route but wants a different outcome?"],
      ["Beyond the map", "What unexpected custom forces the group to adapt?"],
      ["The true cost", "Which sacrifice would success require?"],
      ["The reckoning", "How can the hero use a rule the reader already understands?"],
      ["A new balance", "What will people tell each other about this journey?"],
    ],
  },
];
